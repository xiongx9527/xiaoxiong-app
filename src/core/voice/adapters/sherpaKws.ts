/**
 * KWS 适配器：sherpa-onnx 本地唤醒（完全离线，无 API Key）。
 *
 * 依赖包：@siteed/sherpa-onnx.rn（MIT）或 react-native-sherpa-onnx。
 * 不同版本 API 名称有差异，这里在加载时尝试多种候选，集中在本文件适配。
 * 加载失败会抛出明确错误（不静默降级），因为 KWS 是核心本地能力。
 */

import { resolveModelPath } from '../modelPaths';
import type { IKws } from '../types';
import { t } from '../../../i18n';

type NativeKws = {
  onKeywordDetected?: (cb: (k: string) => void) => void;
  onKeyword?: (cb: (k: string) => void) => void;
  feedAudio?: (pcm: Int16Array) => void;
  acceptWaveform?: (pcm: Int16Array) => void;
  stop?: () => Promise<void> | void;
  close?: () => Promise<void> | void;
};

export interface SherpaKwsOptions {
  keywords: string[];
  threshold?: number;
  modelPath?: string;
}

/** 动态加载 sherpa-onnx RN 模块，尝试多种导出形态 */
function loadSherpa(): any {
  for (const name of ['@siteed/sherpa-onnx.rn', 'react-native-sherpa-onnx']) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require(name);
      const candidate = mod?.SherpaOnnx ?? mod?.default?.SherpaOnnx ?? mod?.default ?? mod;
      if (candidate) return candidate;
    } catch { /* 尝试下一个包 */ }
  }
  return null;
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
    const sherpa = loadSherpa();
    if (!sherpa) {
      throw new Error(t('error.kwsUnavailable'));
    }

    const cfg = {
      modelPath: this.modelPath,
      keywords: this.options.keywords,
      threshold: this.options.threshold ?? 0.8,
    };
    // 不同版本的工厂方法名不同，逐一尝试
    const factories = [
      'createKeywordSpotter', 'createKeywordsSpotter', 'createKws',
      'createKeywordSpotterFromConfig',
    ];
    let created: NativeKws | null = null;
    for (const fn of factories) {
      if (typeof sherpa[fn] === 'function') {
        try {
          created = await sherpa[fn](cfg) as NativeKws;
          break;
        } catch { /* 尝试下一个 */ }
      }
    }
    if (!created) throw new Error('KWS 初始化失败：sherpa-onnx 未提供可用的 createKeywordSpotter 系列方法');

    this.native = created;
    const bind = created.onKeywordDetected ?? created.onKeyword;
    bind?.call(created, (k: string) => this.keywordCb?.(k));
    this.runningFlag = true;
  }

  async stop(): Promise<void> {
    await this.native?.stop?.();
    await this.native?.close?.();
    this.native = null;
    this.runningFlag = false;
  }

  feedAudio(pcm: Int16Array): void {
    if (!this.native) return;
    if (typeof this.native.feedAudio === 'function') this.native.feedAudio(pcm);
    else if (typeof this.native.acceptWaveform === 'function') this.native.acceptWaveform(pcm);
  }

  onKeywordDetected(cb: (keyword: string) => void): void {
    this.keywordCb = cb;
  }

  get running(): boolean {
    return this.runningFlag;
  }
}
