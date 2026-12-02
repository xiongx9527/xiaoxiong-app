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
 * 攒齐所有帧 → 拼成完整 WAV → 写临时文件 → 交给原生播放器。
 * 相比 HTTP 整段下载，首帧到达更早（服务端流式上游可边合成边推）。
 * 失败时回退到 HTTP ApiTts（由调用方处理）。
 */
import { Paths, File } from 'expo-file-system';
import { writeAsStringAsync, EncodingType } from 'expo-file-system/legacy';
import type { ApiEndpointConfig } from '../../../config';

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
  const key = api.apiKey ? `?api_key=${encodeURIComponent(api.apiKey)}` : '';
  const url = `${base}/ws/inference${key}`;

  return new Promise<string>((resolve, reject) => {
    const ws = new WebSocket(url);
    (ws as unknown as { binaryType: string }).binaryType = 'arraybuffer';
    const chunks: ArrayBuffer[] = [];
    let started = false;
    let settled = false;
    let firstFrame = false;

    const timer = setTimeout(() => {
      if (!settled) { settled = true; try { ws.close(); } catch {} reject(new Error('流式 TTS 超时')); }
    }, TTS_TIMEOUT_MS);
    const openTimer = setTimeout(() => {
      if (!started && !settled) { settled = true; clearTimeout(timer); try { ws.close(); } catch {} reject(new Error('流式 TTS 建连超时')); }
    }, OPEN_TIMEOUT_MS);

    ws.onopen = () => {
      ws.send(JSON.stringify({
        header: { action: 'run-task', task_id: `tts-${Date.now()}` },
        payload: {
          task: 'tts',
          // model/provider 不传，沿用服务端全局 TTS_PROVIDER
          parameters: { ...(voice ? { voice } : {}) },
        },
      }));
    };

    ws.onmessage = (ev: WebSocketMessageEvent) => {
      const data = ev.data;
      if (typeof data === 'string') {
        let msg: { header?: { action?: string; error_code?: string; error_message?: string } };
        try { msg = JSON.parse(data); } catch { return; }
        const action = msg.header?.action;
        if (action === 'task-started') {
          started = true;
          clearTimeout(openTimer);
          ws.send(JSON.stringify({
            header: { action: 'continue-task', task_id: 'tts' },
            payload: { input: { text } },
          }));
          ws.send(JSON.stringify({ header: { action: 'finish-task' }, payload: {} }));
        } else if (action === 'task-failed') {
          if (!settled) {
            settled = true; clearTimeout(timer); clearTimeout(openTimer);
            try { ws.close(); } catch {}
            reject(new Error(msg.header?.error_message || msg.header?.error_code || '流式 TTS 失败'));
          }
        } else if (action === 'task-finished') {
          if (!settled) {
            settled = true; clearTimeout(timer);
            try { ws.close(); } catch {}
            // 攒齐所有帧 → 拼成完整 WAV
            const total = chunks.reduce((n, c) => n + c.byteLength, 0);
            const merged = new Uint8Array(total);
            let off = 0;
            for (const c of chunks) { merged.set(new Uint8Array(c), off); off += c.byteLength; }
            if (!total) { reject(new Error('流式 TTS 无音频数据')); return; }
            const f = new File(Paths.cache, `tts-stream-${Date.now()}.wav`);
            void writeAsStringAsync(f.uri, bytesToBase64(merged.buffer), { encoding: EncodingType.Base64 })
              .then(() => resolve(f.uri))
              .catch(reject);
          }
        }
      } else {
        // 二进制音频帧
        const buf = data as ArrayBuffer;
        chunks.push(buf.slice(0));
        if (!firstFrame) { firstFrame = true; onStart?.(); }
      }
    };

    ws.onerror = () => {
      if (!settled) { settled = true; clearTimeout(timer); clearTimeout(openTimer); reject(new Error('流式 TTS 连接错误')); }
    };
  });
}
