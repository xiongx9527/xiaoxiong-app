/**
 * TTS 适配器（RN 侧）：端侧 sherpa-onnx 流式合成 + 远程 API 直连。
 *
 * 远程 API 用服务自身的 token 鉴权（服务端验证），RN 直连，少一跳 IPC。
 */

import { resolveModelPath } from '../modelPaths';
import type { ITts } from '../types';
import type { ApiEndpointConfig } from '../../../config';
import { Paths, File } from 'expo-file-system';
import { writeAsStringAsync, EncodingType } from 'expo-file-system/legacy';
import { synthesizeStreamingTts } from './streamingTts';
import { stopAudioFile } from '../../audio/sootheSounds';

/** 播报生命周期回调（由 VoiceSession 注入）：真正出声开始时停慢提示；播完时结束 speaking 态 */
let ttsPlaybackStart: (() => void) | null = null;
let ttsPlaybackDone: (() => void) | null = null;
let ttsSegmentDone: (() => void) | null = null; // 每段播完（喂看门狗）
let ttsDoneTimer: ReturnType<typeof setTimeout> | null = null;
/** 队列中待播段数：所有段播完才通知 done（不靠 debounce 时序） */
let pendingSegments = 0;
export function setTtsPlaybackCallbacks(onStart: () => void, onDone: () => void, onSegmentDone?: () => void): void {
  ttsPlaybackStart = onStart;
  ttsPlaybackDone = onDone;
  ttsSegmentDone = onSegmentDone ?? null;
}
function notifyTtsStart(): void {
  if (ttsDoneTimer) { clearTimeout(ttsDoneTimer); ttsDoneTimer = null; }
  ttsPlaybackStart?.();
}
/** 一段播完：还有后续段则只重置，队列空了才真正通知结束 */
function notifyTtsDone(): void {
  if (ttsDoneTimer) clearTimeout(ttsDoneTimer);
  ttsDoneTimer = setTimeout(() => {
    ttsDoneTimer = null;
    if (pendingSegments === 0) ttsPlaybackDone?.();
  }, 200);
}

export class SherpaTts implements ITts {
  private player: { writePcmChunk?: (p: Int16Array) => void; stopPcmPlayer?: () => void } | null = null;
  private readonly modelDir: string;

  constructor(modelType: string, modelDir?: string) {
    this.modelDir = modelDir ?? resolveModelPath('tts', modelType);
    void this.modelDir;
  }

  async enqueue(text: string): Promise<void> {
    // 真实实现：
    // const { createStreamingTTS } = await import('@siteed/sherpa-onnx.rn/tts');
    // const tts = await createStreamingTTS({ modelDir: this.modelDir, modelType: 'vits' });
    // tts.onAudioChunk(pcm => player.writePcmChunk(pcm));
    void text;
  }

  async stop(): Promise<void> {
    this.player?.stopPcmPlayer?.();
    this.player = null;
  }

  get pauseMicWhileSpeaking(): boolean { return true; }
}

/** 远程 TTS：RN 直连，token 由远程 API 验证，音频写临时文件后交给原生播放器 */
export class ApiTts implements ITts {
  private playing = false;
  private readonly onAudio: (uri: string) => Promise<void>;
  /** 串行播放队列：每段等前一段播完，杜绝多片段同时播报 */
  private queue: Promise<void> = Promise.resolve();
  /** epoch：stop() 时递增，让排队/进行中的段作废（唤醒词打断时终止一切） */
  private epoch = 0;

  constructor(
    private readonly cfg: ApiEndpointConfig,
    onAudio: (uri: string) => Promise<void>,
  ) {
    this.onAudio = onAudio;
  }

  /** HTTP 整段合成（短句走这条：无 WS 握手开销，直接返回 WAV） */
  private async synthesizeHttp(text: string): Promise<string> {
    const base = this.cfg.baseUrl.replace(/\/$/, '');
    const url = base.endsWith('/v1')
      ? `${base}/audio/speech`
      : (base.includes('/voice') ? `${base}/v1/audio/speech` : `${base}/voice/v1/audio/speech`);

    // XHR arraybuffer + 写临时文件（RN Hermes 无 ReadableStream，不用 fetch().blob()）
    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.responseType = 'arraybuffer';
      xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.setRequestHeader('Authorization', `Bearer ${this.cfg.apiKey}`);
      for (const [k, v] of Object.entries(this.cfg.headers ?? {})) xhr.setRequestHeader(k, v);
      xhr.onload = () => {
        if (xhr.status < 200 || xhr.status >= 300) { reject(new Error(`TTS API ${xhr.status}`)); return; }
        resolve(xhr.response as ArrayBuffer);
      };
      xhr.onerror = () => reject(new Error('TTS 网络错误'));
      xhr.ontimeout = () => reject(new Error('TTS 请求超时'));
      xhr.send(JSON.stringify({
        provider: this.cfg.provider ?? 'builtin',
        model: this.cfg.model,
        input: text,
        voice: this.cfg.voice ?? 'zh-CN-XiaoxiaoNeural',
        response_format: 'wav',
      }));
    });
    const f = new File(Paths.cache, `tts-${Date.now()}.wav`);
    await writeAsStringAsync(f.uri, arrayBufferToBase64(bytes), { encoding: EncodingType.Base64 });
    return f.uri;
  }

  /** 合成单段（短句 HTTP / 长句 WS），返回本地 WAV URI */
  private async synthesize(text: string): Promise<string> {
    if (text.length <= 12) return this.synthesizeHttp(text);
    try {
      return await synthesizeStreamingTts(text, {
        api: this.cfg, voice: this.cfg.voice,
        onStart: () => notifyTtsStart(),
      });
    } catch {
      return this.synthesizeHttp(text);
    }
  }

  /**
   * 合成与播放流水线：
   * - synthQueue：合成任务立即启动（并行预取），当前段播放时下一段已在合成
   * - playQueue：播放严格串行，等合成结果就绪后播
   * 这样段间停顿只有「播放切换」，不再等待 2-3s 合成。
   */
  private synthQueue: Promise<string> = Promise.resolve('');
  private synthFirst = true;

  async enqueue(text: string): Promise<void> {
    this.playing = true;
    pendingSegments++;
    const myEpoch = this.epoch; // 本段归属：stop() 后 epoch 变化则作废

    // 合成立即入队启动（不等播放）；已作废则跳过合成
    const synthTask = this.synthFirst
      ? (myEpoch === this.epoch ? this.synthesize(text) : Promise.resolve(''))
      : this.synthQueue.then(() => (myEpoch === this.epoch ? this.synthesize(text) : ''));
    this.synthQueue = synthTask.catch(() => '');
    this.synthFirst = false;

    // 播放串行：等前一段播完 + 本段合成好；播放前再查一次 epoch
    const playTask = this.queue.then(async () => {
      if (myEpoch !== this.epoch) return; // 已被 stop 作废
      const uri = await synthTask;
      if (!uri || myEpoch !== this.epoch) return; // 合成失败或已作废
      notifyTtsStart(); // 真正出声才停慢提示
      await this.onAudio(uri);
    });
    this.queue = playTask.catch(() => undefined);

    try {
      await playTask;
    } finally {
      pendingSegments--;
      ttsSegmentDone?.();
      notifyTtsDone();
    }
  }

  /** 终止一切：作废队列所有段 + 停止当前播放 */
  async stop(): Promise<void> {
    this.playing = false;
    this.epoch++;
    pendingSegments = 0;
    stopAudioFile();
  }

  get pauseMicWhileSpeaking(): boolean { return true; }
}

/** ArrayBuffer → base64（纯 JS，不依赖 btoa/atob，Hermes 兼容性最好） */
function arrayBufferToBase64(buf: ArrayBuffer): string {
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

/**
 * 系统 TTS（OS 自带，零成本、不依赖远程 API）：作为主 TTS 故障时的兜底通道。
 * 不看屏幕场景下，这是安抚提示能"听得见"的最后保障。
 * 通过注入 speak/stop 实现（如 react-native-tts），未注入时静默（仅留 UI 文字）。
 */
let systemSpeak: ((text: string) => Promise<void>) | null = null;
let systemStop: (() => Promise<void>) | null = null;

export function setSystemTtsImpl(speak: (text: string) => Promise<void>, stop: () => Promise<void>): void {
  systemSpeak = speak;
  systemStop = stop;
}
export function isSystemTtsReady(): boolean { return !!systemSpeak; }

export class SystemTts implements ITts {
  async enqueue(text: string): Promise<void> {
    if (!systemSpeak) return; // 未注入：静默降级，UI 仍有文字
    notifyTtsStart();
    await systemSpeak(text);
    notifyTtsDone();
  }
  async stop(): Promise<void> { await systemStop?.(); }
  get pauseMicWhileSpeaking(): boolean { return true; }
}
