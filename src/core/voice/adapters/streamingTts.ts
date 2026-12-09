/**
 * 流式 TTS（边合成边收）：走 WS /voice/v1/ws/inference 的 TTS 任务。
 *
 * 协议（WS 文档）：
 *   C→S run-task { payload:{ task:'tts', parameters:{ voice? } } }
 *   S→C task-started
 *   C→S continue-task { payload:{ input:{ text } } }
 *   C→S finish-task
 *   S→C 二进制音频帧（首帧带 WAV 头、后续裸 PCM；攒起来即完整 WAV）
 *   S→C task-finished
 *
 * 攒齐所有帧 → 按实际 PCM 长度重写 WAV 头（首帧头的 length 字段无效）→ 写文件 → 播放器。
 * 服务端约定推完帧后发 task-finished；帧空闲 5s 仅作兜底。
 * 失败时回退到 HTTP ApiTts（由调用方处理）。
 * 详见 docs/server-protocol-issues.md。
 */
import { Paths, File } from 'expo-file-system';
import { writeAsStringAsync, EncodingType } from 'expo-file-system/legacy';
import type { ApiEndpointConfig } from '../../../config';
import { getApiKey } from '../../../config';
import { fadePcmEdges } from './pcmFade';
import { acquireTtsConn, nextTtsTaskId } from './ttsConnPool';

const OPEN_TIMEOUT_MS = 8000;
const TTS_TIMEOUT_MS = 30000;

/** ArrayBuffer → base64（纯 JS，不依赖 btoa） */
function bytesToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const table = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i], b1 = i + 1 < bytes.length ? bytes[i + 1] : 0, b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += table[(n >> 18) & 63] + table[(n >> 12) & 63] +
      (i + 1 < bytes.length ? table[(n >> 6) & 63] : '=') +
      (i + 2 < bytes.length ? table[n & 63] : '=');
  }
  return out;
}

/** TTS WS 连接状态（每次合成新建连接，播完即关；调试显示用） */
export type TtsConnState = 'idle' | 'connecting' | 'synthesizing' | 'ready' | 'failed';
let ttsConnState: TtsConnState = 'idle';
export function getTtsConnState(): TtsConnState { return ttsConnState; }

export interface StreamingTtsOptions {
  api: ApiEndpointConfig;
  voice?: string;
  onStart?: () => void; // 首帧到达（真正出声）回调
}

/** 合成文本，返回完整 WAV 的本地 file:// URI */
export async function synthesizeStreamingTts(
  text: string,
  { api, voice, onStart }: StreamingTtsOptions,
): Promise<string> {
  const httpBase = api.baseUrl.replace(/\/$/, '');
  const base = httpBase.replace(/^http/, 'ws');
  const resolvedKey = getApiKey(api.apiKey);
  const key = resolvedKey ? `?api_key=${encodeURIComponent(resolvedKey)}` : '';
  const url = `${base}/ws/inference${key}`;

  ttsConnState = 'connecting';
  // 从连接池借一条长连接（duplex 复用）；拿不到（排队超时）则走 HTTP 兜底
  const pooled = await acquireTtsConn(api);
  if (!pooled) throw new Error('TTS 连接排队超时');
  const { ws, release, invalidate } = pooled;
  return new Promise<string>((resolve, reject) => {
    const chunks: ArrayBuffer[] = [];
    let started = false;
    let settled = false;
    let firstFrame = false;

    let idleTimer: ReturnType<typeof setTimeout> | null = null;

    /** 攒齐音频帧 → 按实际长度重写 WAV 头 → 写文件 → resolve */
    const finishWithAudio = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      // 成功合成：归还连接到池（不 close，供下一轮复用）。注意在写 WAV 之前归还——
      // 此时本轮音频已收齐，服务端不会再推帧；下一轮 lease 会清掉旧 handler 防污染。
      release();
      const total = chunks.reduce((n, c) => n + c.byteLength, 0);
      if (total < 44) { ttsConnState = 'failed'; reject(new Error('流式 TTS 无音频数据（空帧/仅头）')); return; }
      const merged = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { merged.set(new Uint8Array(c), off); off += c.byteLength; }

      // 服务端首帧的 WAV 头只按第一片段大小写（data size 偏小），直接拼会导致播放器只读前面一小段。
      // 按实际 PCM 长度重写 44 字节头。
      const dv = new DataView(merged.buffer);
      const hasHeader = merged.length >= 44 && String.fromCharCode(...merged.slice(0, 4)) === 'RIFF';
      const sampleRate = hasHeader ? dv.getUint32(24, true) : 24000;
      const channels = hasHeader ? dv.getUint16(22, true) : 1;
      const bits = hasHeader ? dv.getUint16(34, true) : 16;
      const pcm = hasHeader ? merged.slice(44) : merged;
      if (pcm.length < 256) { ttsConnState = 'failed'; reject(new Error('流式 TTS 无有效 PCM 数据')); return; } // 空帧/仅头不算成功
      // 首尾淡入淡出：消除每句开头「哒」的爆音（服务端 TTS 首样本突变）
      fadePcmEdges(pcm, sampleRate, bits);
      const wav = new Uint8Array(44 + pcm.length);
      const wv = new DataView(wav.buffer);
      const ascii = (s: string, at: number) => { for (let i = 0; i < s.length; i++) wv.setUint8(at + i, s.charCodeAt(i)); };
      ascii('RIFF', 0); wv.setUint32(4, 36 + pcm.length, true); ascii('WAVE', 8);
      ascii('fmt ', 12); wv.setUint32(16, 16, true); wv.setUint16(20, 1, true);
      wv.setUint16(22, channels, true); wv.setUint32(24, sampleRate, true);
      wv.setUint32(28, sampleRate * channels * (bits / 8), true);
      wv.setUint16(32, channels * (bits / 8), true); wv.setUint16(34, bits, true);
      ascii('data', 36); wv.setUint32(40, pcm.length, true);
      wav.set(pcm, 44);

      const f = new File(Paths.cache, `tts-stream-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.wav`);
      void writeAsStringAsync(f.uri, bytesToBase64(wav.buffer), { encoding: EncodingType.Base64 })
        .then(() => { ttsConnState = 'ready'; resolve(f.uri); })
        .catch((e) => { ttsConnState = 'failed'; reject(e); });
    };

    const timer = setTimeout(() => {
      if (!settled) {
        // 超时兜底：服务端不发 task-finished，但已有音频帧就当完成，别丢掉音频
        if (chunks.length) finishWithAudio();
        else { settled = true; ttsConnState = 'failed'; invalidate(); reject(new Error('流式 TTS 超时')); }
      }
    }, TTS_TIMEOUT_MS);
    const openTimer = setTimeout(() => {
      if (!started && !settled) {
        console.log('[TTS-DIAG] openTimer-FIRE', taskId, 'readyState=' + ws.readyState, 'started=' + started);
        settled = true; clearTimeout(timer); invalidate(); reject(new Error('流式 TTS 建连超时'));
      }
    }, OPEN_TIMEOUT_MS);

    const taskId = nextTtsTaskId();
    const sendRunTask = () => {
      ws.send(JSON.stringify({
        header: { action: 'run-task', task_id: taskId },
        payload: {
          task: 'tts',
          // model/provider 不传，沿用服务端全局 TTS_PROVIDER
          parameters: { ...(voice ? { voice } : {}) },
        },
      }));
    };
    // CLOSED（3）：连接已被服务端关闭，别干等一个永不会触发的 onopen 8s，立即失败走 HTTP 兜底。
    // 复用连接已 OPEN（数值 1）就直接发；新建连接（CONNECTING=0）等 onopen。不依赖 WebSocket.OPEN 常量。
    if (ws.readyState === 3) {
      console.log('[TTS-DIAG] conn-CLOSED', taskId);
      settled = true; clearTimeout(timer); clearTimeout(openTimer); invalidate();
      reject(new Error('TTS 连接已关闭'));
      return;
    }
    if (ws.readyState === 1 || ws.readyState === WebSocket.OPEN) {
      console.log('[TTS-DIAG] run-task-reuse', taskId, 'readyState=' + ws.readyState);
      sendRunTask();
    } else {
      console.log('[TTS-DIAG] wait-onopen', taskId, 'readyState=' + ws.readyState, 'OPEN=' + WebSocket.OPEN);
      ws.onopen = sendRunTask;
    }

    ws.onmessage = (ev: WebSocketMessageEvent) => {
      const data = ev.data;
      if (typeof data === 'string') {
        let msg: { header?: { action?: string; task_id?: string; error_code?: string; error_message?: string } };
        try { msg = JSON.parse(data); } catch { return; }
        // 复用连接：严格按 task_id 过滤上一轮迟到的消息
        if (msg.header?.task_id && msg.header.task_id !== taskId) {
          console.log('[TTS-DIAG] msg-drop', msg.header.task_id, 'want=' + taskId, msg.header.action);
          return;
        }
        const action = msg.header?.action;
        if (action === 'task-started') {
          console.log('[TTS-DIAG] task-started', taskId, 'readyState=' + ws.readyState);
          started = true;
          ttsConnState = 'synthesizing';
          clearTimeout(openTimer);
          ws.send(JSON.stringify({
            header: { action: 'continue-task', task_id: taskId },
            payload: { input: { text } },
          }));
          ws.send(JSON.stringify({ header: { action: 'finish-task' }, payload: {} }));
        } else if (action === 'task-failed') {
          ttsConnState = 'failed';
          if (!settled) {
            settled = true; clearTimeout(timer); clearTimeout(openTimer);
            invalidate();
            reject(new Error(msg.header?.error_message || msg.header?.error_code || '流式 TTS 失败'));
          }
        } else if (action === 'task-finished') {
          console.log('[TTS-DIAG] task-finished', taskId);
          ttsConnState = 'ready';
          finishWithAudio();
        }
      } else {
        // 二进制音频帧
        const buf = data as ArrayBuffer;
        chunks.push(buf.slice(0));
        if (!firstFrame) { firstFrame = true; onStart?.(); }
        // 服务端推完帧后一定发 task-finished，收到即播放。空闲计时仅作兜底（防服务端偶发不发）。
        // 文字多/合成慢时帧间隔可能 >5s，短空闲会提前 finish 导致只播前半段——加大到 15s。
        // 不能用短空闲提前关连接：finishWithAudio 会 close WS，后续音频帧会丢。
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => finishWithAudio(), 15000);
      }
    };

    ws.onerror = () => {
      ttsConnState = 'failed';
      if (!settled) { settled = true; clearTimeout(timer); clearTimeout(openTimer); reject(new Error('流式 TTS 连接错误')); }
    };
  });
}

// 连接池状态/控制（供 debug 面板与 stop 使用）
export { getTtsConnStats, invalidateTtsPool, ttsPoolGeneration } from './ttsConnPool';
