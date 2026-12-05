/**
 * KWS 适配器：sherpa-onnx 本地唤醒（完全离线，无 API Key）。
 *
 * 使用 @siteed/sherpa-onnx.rn 的实际 API：SherpaOnnx.KWS.init / acceptWaveform / release。
 * 唤醒检测是轮询式：feedAudio 送 PCM，返回结果里 detected=true 时触发回调。
 */

import { resolveModelPath } from '../modelPaths';
import type { IKws } from '../types';
import { t } from '../../i18n';

type KwsApi = {
  init(config: Record<string, unknown>): Promise<{ success: boolean; error?: string }>;
  acceptWaveform(sampleRate: number, samples: number[]): Promise<{ success: boolean; detected: boolean; keyword: string; error?: string }>;
  release(): Promise<{ released: boolean }>;
};

export interface SherpaKwsOptions {
  keywords: string[];
  threshold?: number;
  modelPath?: string;
}

let kwsCalls = 0;
let kwsDetects = 0;
let kwsLastDetectAt = 0;
let kwsLastKeyword = '';
export function getKwsStats(): { calls: number; detects: number; lastDetectAt: number; lastKeyword: string } {
  return { calls: kwsCalls, detects: kwsDetects, lastDetectAt: kwsLastDetectAt, lastKeyword: kwsLastKeyword };
}

/** 加载 sherpa-onnx RN 模块（静态 require，Metro 可分析） */
function loadKws(): KwsApi | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('@siteed/sherpa-onnx.rn');
    const SherpaOnnx = mod?.default ?? mod;
    return SherpaOnnx?.KWS ?? null;
  } catch {
    return null;
  }
}

export class SherpaKws implements IKws {
  private runningFlag = false;
  private readonly modelPath: string;
  private keywordCb: ((k: string) => void) | null = null;
  /** 串行喂入队列：acceptWaveform 必须按音频顺序逐帧处理，并发调用会乱序丢检测 */
  private queue: Int16Array[] = [];
  private pumping = false;

  constructor(private readonly options: SherpaKwsOptions) {
    this.modelPath = options.modelPath ?? resolveModelPath('kws');
  }

  async start(): Promise<void> {
    if (this.runningFlag) return;
    const kws = loadKws();
    if (!kws) throw new Error('KWS module unavailable');

    // Android 传 file:///android_asset/models/kws，由原生 KWSHandler 复制到私有目录后加载
    const res = await kws.init({
      modelDir: this.modelPath,
      modelType: 'zipformer2',
      keywordsFile: 'keywords.txt',
      keywordsThreshold: 0.1,   // 降低阈值，提升唤醒灵敏度
      keywordsScore: 1.0,
      maxActivePaths: 8,
      numThreads: 1,   // 单线程推理：3.3M int8 模型够实时，省 CPU/耗电
      modelFiles: {
        encoder: 'encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
        decoder: 'decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
        joiner: 'joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
        tokens: 'tokens.txt',
      },
    });
    if (!res.success) throw new Error(res.error || 'KWS init failed');
    this.runningFlag = true;
  }

  async stop(): Promise<void> {
    if (!this.runningFlag) return;
    this.queue = [];
    this.pending = [];
    const kws = loadKws();
    await kws?.release?.();
    this.runningFlag = false;
  }

  /** 攒帧缓冲：每 2 帧（200ms）推理一次，CPU/耗电减半，音频仍连续不丢 */
  private pending: Int16Array[] = [];

  feedAudio(pcm: Int16Array): void {
    if (!this.runningFlag) return;
    this.pending.push(pcm);
    if (this.pending.length < 2) return;
    // 拼接而不是丢弃：KWS 需要连续音频流，隔帧丢会导致检测失效
    const total = this.pending.reduce((n, b) => n + b.length, 0);
    const merged = new Int16Array(total);
    let off = 0;
    for (const b of this.pending) { merged.set(b, off); off += b.length; }
    this.pending = [];
    // 入队后由 pump 串行消费：保证 acceptWaveform 严格按音频顺序执行。
    // 直接并发 void acceptWaveform 会让多帧同时在途，原生侧处理顺序不可控。
    this.queue.push(merged);
    // 防御积压：超过 25 段（5s）丢最早的，避免越喂越慢
    if (this.queue.length > 25) this.queue.splice(0, this.queue.length - 25);
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    const kws = loadKws();
    if (!kws) return;
    this.pumping = true;
    try {
      while (this.runningFlag && this.queue.length) {
        const frame = this.queue.shift()!;
        // 关键：sherpa C++ 期望 float PCM [-1,1]，麦克风给的是 Int16 [-32768,32767]
        const floatSamples = Array.from(frame, s => s / 32768);
        try {
          const res = await kws.acceptWaveform(16000, floatSamples);
          kwsCalls++;
          if (res.success && res.detected && res.keyword) {
            kwsDetects++;
            kwsLastDetectAt = Date.now();
            kwsLastKeyword = res.keyword;
            this.keywordCb?.(res.keyword);
          }
        } catch { /* 单帧检测失败不中断会话 */ }
      }
    } finally {
      this.pumping = false;
    }
  }

  onKeywordDetected(cb: (keyword: string) => void): void {
    this.keywordCb = cb;
  }

  get running(): boolean {
    return this.runningFlag;
  }
}
