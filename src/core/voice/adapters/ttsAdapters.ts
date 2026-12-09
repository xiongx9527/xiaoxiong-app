/**
 * TTS 适配器（RN 侧）：端侧 sherpa-onnx 流式合成 + 远程 API 直连。
 *
 * 远程 API 用服务自身的 token 鉴权（服务端验证），RN 直连，少一跳 IPC。
 */

import { resolveModelPath } from '../modelPaths';
import type { ITts } from '../types';
import type { ApiEndpointConfig } from '../../../config';
import { getApiKey } from '../../../config';
import { Paths, File } from 'expo-file-system';
import { writeAsStringAsync, EncodingType } from 'expo-file-system/legacy';
import { synthesizeStreamingTts, invalidateTtsPool, ttsPoolGeneration } from './streamingTts';
import { stopAudioFile } from '../../audio/sootheSounds';
import { deleteTempFile } from '../../cacheManager';

/** 播报生命周期回调（由 VoiceSession 注入）：真正出声开始时停慢提示；播完时结束 speaking 态 */
let ttsPlaybackStart: (() => void) | null = null;
let ttsPlaybackDone: (() => void) | null = null;
let ttsSegmentDone: (() => void) | null = null; // 每段播完（喂看门狗）
let ttsDoneTimer: ReturnType<typeof setTimeout> | null = null;
/** 队列中待播段数：所有段播完才通知 done（不靠 debounce 时序） */
let pendingSegments = 0;
/** 播报队列是否已空（供会话层判断失败段是否还有后续段在播，避免提前收尾隐藏文字） */
export function isTtsQueueEmpty(): boolean { return pendingSegments <= 0; }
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
    console.log('[TTS-DIAG] allDone-timer', 'pending=' + pendingSegments);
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
  /** 提示音缓存版本：TTS 供应商/音色策略变更时 bump，让旧缓存整体失效 */
  private static readonly PROMPT_CACHE_VERSION = 'v1';

  private playing = false;
  private readonly onAudio: (uri: string) => Promise<void>;
  /** 串行播放队列：每段等前一段播完，杜绝多片段同时播报 */
  private queue: Promise<void> = Promise.resolve();
  /** epoch：stop() 时递增，让排队/进行中的段作废（唤醒词打断时终止一切） */
  private epoch = 0;
  /** 提示音独立通道占用标记：同一时刻只播一个提示音，避免叠音 */
  private promptBusy = false;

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
      const authKey = getApiKey(this.cfg.apiKey);
      if (authKey) xhr.setRequestHeader('Authorization', `Bearer ${authKey}`);
      for (const [k, v] of Object.entries(this.cfg.headers ?? {})) xhr.setRequestHeader(k, v);
      xhr.onload = () => {
        if (xhr.status < 200 || xhr.status >= 300) { reject(new Error(`TTS API ${xhr.status}`)); return; }
        resolve(xhr.response as ArrayBuffer);
      };
      xhr.onerror = () => reject(new Error('TTS 网络错误'));
      xhr.ontimeout = () => reject(new Error('TTS 请求超时'));
      // 不传 provider/model，沿用服务端全局 TTS_PROVIDER / TTS_UPSTREAM_MODEL；
      // voice 仅在显式配置时传，绝不硬编码 Edge-TTS 音色（DashScope 没有该声音）。
      const payload: Record<string, string> = {
        input: text,
        response_format: 'wav',
      };
      if (this.cfg.voice) payload.voice = this.cfg.voice;
      xhr.send(JSON.stringify(payload));
    });
    // 多段并行合成时，排队超时的几段会在同一毫秒走 HTTP 兜底：
    // 文件名只带 Date.now() 会撞车、互相覆盖，导致后几段加载失败、播报断尾。
    // 加随机后缀保证每段文件唯一（流式路径的 tts-stream-* 同理带时间戳+随机）。
    const f = new File(Paths.cache, `tts-http-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.wav`);
    await writeAsStringAsync(f.uri, arrayBufferToBase64(bytes), { encoding: EncodingType.Base64 });
    return f.uri;
  }

  /** 合成单段：走 WS 连接池（长连接复用），HTTP 仅兜底。 */
  private async synthesize(text: string): Promise<string> {
    const myPoolGen = ttsPoolGeneration();
    try {
      // onStart 不在这里开 ducking：并行合成时首帧到达顺序 ≠ 串行播放顺序，
      // 由 playTask 真正播放前统一 notifyTtsStart，保证门控与播放时序一致。
      return await synthesizeStreamingTts(text, { api: this.cfg, voice: this.cfg.voice });
    } catch (e) {
      // stop() 作废在途后不能走 HTTP 兜底，否则会把被打断的内容重新合成播出来
      if (ttsPoolGeneration() !== myPoolGen || (e as Error)?.message === 'TTS 已停止') {
        console.log('[TTS-DIAG] synth-CANCELLED', (e as Error)?.message);
        throw new Error('TTS 已停止');
      }
      console.log('[TTS-DIAG] synth-WS-FAIL->HTTP', (e as Error)?.message, 'len=' + text.length);
      return this.synthesizeHttp(text); // HTTP 兜底：WS 失败才用
    }
  }

  /**
   * 合成与播放流水线（真并行）：
   * - 每段 enqueue 时立即启动 synthesize，不等上一段（多段合成并行，总时长≈单次合成）
   * - playQueue：播放严格串行，按入队顺序等各自合成结果就绪后播
   * 这样段间停顿只有「播放切换」，不再累加每段 7s 的合成时间。
   */

  async enqueue(text: string): Promise<void> {
    this.playing = true;
    pendingSegments++;
    const myEpoch = this.epoch; // 本段归属：stop() 后 epoch 变化则作废

    // 真并行：本段合成立即启动，不等待前一段；已作废则跳过。
    // synthTask 保留本段错误交由 playTask 抛出，让上层做兜底。
    const synthTask = myEpoch === this.epoch ? this.synthesize(text) : Promise.resolve('');

    // 播放串行：等前一段播完 + 本段合成好；播放前再查一次 epoch
    const playTask = this.queue.then(async () => {
      if (myEpoch !== this.epoch) {
        // 已被 stop 作废：等合成结束删掉临时文件，不占队列
        void synthTask.then(u => { if (u) deleteTempFile(u); }).catch(() => undefined);
        return;
      }
      const uri = await synthTask;
      if (!uri) return; // 合成失败
      if (myEpoch !== this.epoch) { deleteTempFile(uri); return; } // 合成期间被作废
      notifyTtsStart(); // 真正出声才停慢提示
      try {
        await this.onAudio(uri);
      } finally {
        // 播完即删临时 WAV：这些文件每次合成都新建，不删会无限累积
        deleteTempFile(uri);
      }
    });
    this.queue = playTask.catch(() => undefined);

    try {
      await playTask;
      // 只有真正播放成功才通知 done：失败时若也通知，UI 会误报「播报完成」
      pendingSegments--;
      console.log('[TTS-DIAG] play-OK', 'left=' + pendingSegments, 'epoch=' + myEpoch, 'cur=' + this.epoch);
      ttsSegmentDone?.();
      notifyTtsDone();
    } catch (e) {
      pendingSegments--;
      console.log('[TTS-DIAG] play-FAIL', (e as Error)?.message, 'left=' + pendingSegments);
      ttsSegmentDone?.();
      // 播放失败不通知 done，交给上层 speak() 的 catch 走兜底/失败态
      throw e;
    }
  }

  /**
   * 短提示专用通道：HTTP 整段合成（无 WS 握手）+ 直接播放，**不进主播放队列**。
   *
   * 为什么不能复用 enqueue：enqueue 的播放是严格串行的，提示音一旦合成慢/超时，
   * 会占住队列十几秒，后续回答播报全排在队尾 → 用户感知「都没播报了」。
   * 提示音是独立短句，走 HTTP 直连 + 超时；失败直接 reject，由调用方回退本地 MP3。
   *
   * 合成结果落盘缓存：提示音文本固定（「我在」「让我想想」等），只需合成一次，
   * 之后直接播本地文件，省请求、无延迟，断网也能播。
   */
  async enqueuePrompt(text: string, timeoutMs = 3000): Promise<void> {
    if (this.promptBusy) throw new Error('TTS 提示音播放中');
    this.promptBusy = true;
    try {
      const cached = this.getCachedPrompt(text);
      if (cached) {
        console.log('[TTS-PROMPT] cache-HIT', text);
        await this.onAudio(cached);
        return;
      }
      const uri = await withTimeout(this.synthesizeHttp(text), timeoutMs);
      if (!uri) throw new Error('TTS 提示音合成失败');
      console.log('[TTS-PROMPT] synth-OK->cache', text);
      await this.cachePrompt(text, uri);
      try {
        await this.onAudio(uri);
      } finally {
        // 缓存已 copy 到 document，源临时文件播完即删，避免 cache 里累积
        deleteTempFile(uri);
      }
    } catch (e) {
      console.log('[TTS-PROMPT] FAIL', text, (e as Error)?.message);
      throw e;
    } finally {
      this.promptBusy = false;
    }
  }

  /** 提示音缓存文件：文本 + 音色 + 版本决定槽位，换音色/策略后旧缓存自动失效 */
  private promptCacheFile(text: string): File {
    const src = `${ApiTts.PROMPT_CACHE_VERSION}|${this.cfg.voice ?? ''}|${text}`;
    // FNV-1a：稳定短哈希，避免文件名过长或含非法字符
    let h = 0x811c9dc5;
    for (let i = 0; i < src.length; i++) {
      h ^= src.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return new File(Paths.document, `tts-prompt-${h.toString(36)}.wav`);
  }

  private getCachedPrompt(text: string): string | null {
    try {
      const f = this.promptCacheFile(text);
      if (f.exists && f.size > 0) return f.uri;
    } catch { /* 缓存读取失败按未命中处理 */ }
    return null;
  }

  /** 提示音缓存是否已就绪（唤醒音据此决定走 TTS 还是先播 MP3） */
  hasPromptCache(text: string): boolean { return this.getCachedPrompt(text) !== null; }

  /**
   * 后台预热提示音缓存：串行合成写盘，不播放。
   * 开关打开时调用，让「我在」等固定提示音提前就绪，唤醒时零延迟走 TTS。
   */
  prewarmPrompts(texts: string[]): void {
    console.log('[TTS-PROMPT] prewarm start n=' + texts.length);
    void texts.reduce<Promise<void>>((p, text) => p.then(async () => {
      if (this.getCachedPrompt(text)) return;
      try {
        const uri = await this.synthesizeHttp(text);
        await this.cachePrompt(text, uri);
        deleteTempFile(uri); // 只保留 document 里的缓存，删掉 cache 源文件
        console.log('[TTS-PROMPT] prewarm-OK', text);
      } catch (e) {
        console.log('[TTS-PROMPT] prewarm-FAIL', text, (e as Error)?.message);
      }
    }), Promise.resolve());
  }

  private async cachePrompt(text: string, srcUri: string): Promise<void> {
    try {
      const src = new File(srcUri);
      if (!src.exists) return;
      await src.copy(this.promptCacheFile(text));
    } catch { /* 缓存写入失败不影响本次播放 */ }
  }

  /** 终止一切：作废队列所有段 + 作废在途合成连接 + 停止当前播放 */
  async stop(): Promise<void> {
    console.log('[TTS-DIAG] TTS-STOP', 'epoch=' + this.epoch + '->' + (this.epoch + 1), 'pending=' + pendingSegments);
    this.playing = false;
    this.epoch++;
    pendingSegments = 0;
    invalidateTtsPool();
    stopAudioFile();
  }

  get pauseMicWhileSpeaking(): boolean { return true; }
}

/** 带超时的 Promise：提示音合成慢就放弃，绝不拖住调用方 */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('TTS 提示音合成超时')), ms);
    p.then(
      v => { clearTimeout(timer); resolve(v); },
      e => { clearTimeout(timer); reject(e); },
    );
  });
}

/** ArrayBuffer → base64（纯 JS，不依赖 btoa/atob，Hermes 兼容性最好） */function arrayBufferToBase64(buf: ArrayBuffer): string {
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
