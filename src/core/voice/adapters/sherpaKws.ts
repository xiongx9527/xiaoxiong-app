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
export function getKwsStats(): { calls: number; detects: number } {
  return { calls: kwsCalls, detects: kwsDetects };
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

  constructor(private readonly options: SherpaKwsOptions) {
    this.modelPath = options.modelPath ?? resolveModelPath('kws');
  }

  async start(): Promise<void> {
    if (this.runningFlag) return;
    const kws = loadKws();
    if (!kws) throw new Error(t('error.kwsUnavailable'));

    const res = await kws.init({
      modelDir: this.modelPath,
      modelType: 'zipformer2',
      keywordsFile: 'keywords.txt',
      keywordsThreshold: 0.1,   // 降低阈值，提升唤醒灵敏度
      keywordsScore: 1.0,
      maxActivePaths: 8,
      numThreads: 2,
      modelFiles: {
        encoder: 'encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
        decoder: 'decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
        joiner: 'joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
        tokens: 'tokens.txt',
      },
    });
    if (!res.success) throw new Error(res.error || t('error.kwsInit'));
    this.runningFlag = true;
  }

  async stop(): Promise<void> {
    if (!this.runningFlag) return;
    const kws = loadKws();
    await kws?.release?.();
    this.runningFlag = false;
  }

  feedAudio(pcm: Int16Array): void {
    if (!this.runningFlag) return;
    const kws = loadKws();
    if (!kws) return;
    // 关键：sherpa C++ 期望 float PCM [-1,1]，麦克风给的是 Int16 [-32768,32767]
    const floatSamples = Array.from(pcm, s => s / 32768);
    void kws.acceptWaveform(16000, floatSamples).then(res => {
      kwsCalls++;
      if (res.success && res.detected && res.keyword) {
        kwsDetects++;
        this.keywordCb?.(res.keyword);
      }
    }).catch(() => { /* 检测失败不中断会话 */ });
  }

  onKeywordDetected(cb: (keyword: string) => void): void {
    this.keywordCb = cb;
  }

  get running(): boolean {
    return this.runningFlag;
  }
}
