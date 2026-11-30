/**
 * KWS 适配器：sherpa-onnx 本地唤醒（完全离线，无 API Key）。
 *
 * 依赖包：@siteed/sherpa-onnx.rn（MIT）或 react-native-sherpa-onnx。
 * 注意：不同版本的 API 名称可能有差异，本文件是唯一需要随之调整的地方。
 */

import { resolveModelPath } from '../modelPaths';
import type { IKws } from '../types';

// 运行时按需 require，避免未安装原生模块时 App 直接崩溃（可用 mock 替换）。
type NativeKws = {
  onKeywordDetected?: (cb: (k: string) => void) => void;
  feedAudio?: (pcm: Int16Array) => void;
  stop?: () => Promise<void> | void;
};

export interface SherpaKwsOptions {
  keywords: string[];
  threshold?: number;
  modelPath?: string;
}

export class SherpaKws implements IKws {
  private native: NativeKws | null = null;
  private runningFlag = false;
  private readonly modelPath: string;
  private keywordCb: ((k: string) => void) | null = null;

  constructor(private readonly options: SherpaKwsOptions) {
    this.modelPath = options.modelPath ?? resolveModelPath('kws');
  }

  async start(): Promise<void> {
    if (this.runningFlag) return;
    // 真实实现：
    // const { SherpaOnnx } = await import('@siteed/sherpa-onnx.rn');
    // this.native = await SherpaOnnx.createKeywordSpotter({
    //   modelPath: this.modelPath,
    //   keywords: this.options.keywords,
    //   threshold: this.options.threshold ?? 0.8,
    // });
    // this.native.onKeywordDetected?.(k => this.keywordCb?.(k));
    this.runningFlag = true;
  }

  async stop(): Promise<void> {
    await this.native?.stop?.();
    this.native = null;
    this.runningFlag = false;
  }

  feedAudio(pcm: Int16Array): void {
    this.native?.feedAudio?.(pcm);
  }

  onKeywordDetected(cb: (keyword: string) => void): void {
    this.keywordCb = cb;
  }

  get running(): boolean {
    return this.runningFlag;
  }
}
