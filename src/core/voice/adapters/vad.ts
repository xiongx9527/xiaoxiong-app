/**
 * VAD 适配器：Silero VAD（MIT，无 Key、无遥测、无注册）。
 * sherpa-onnx 内置 VAD；如需独立库可用 @siteed/sherpa-onnx.rn 的 VAD API。
 */

import type { IVad } from '../types';

type NativeVad = {
  feedAudio?: (pcm: Int16Array) => void;
  reset?: () => void;
};

export interface VadOptions {
  /** 端点静音时长（毫秒） */
  silenceMs: number;
  onSpeechStart?: () => void;
  onSpeechEnd?: (segment: Int16Array) => void;
}

export class SileroVad implements IVad {
  private native: NativeVad | null = null;
  private running = false;
  private startCb: (() => void) | null = null;
  private endCb: ((segment: Int16Array) => void) | null = null;
  private buffer: Int16Array[] = [];
  private voiced = false;

  constructor(private readonly options: VadOptions) {}

  async start(): Promise<void> {
    this.running = true;
    this.buffer = [];
    this.voiced = false;
    // 真实实现（版本差异集中在这里）：
    // const { SherpaOnnx } = await import('@siteed/sherpa-onnx.rn');
    // this.native = await SherpaOnnx.createVad({ modelPath: resolveModelPath('vad') });
  }

  async stop(): Promise<void> {
    this.native = null;
    this.running = false;
  }

  feedAudio(pcm: Int16Array): void {
    if (!this.running) return;
    // 简易门控：用能量阈值近似 VAD 行为，真实项目应替换为 Silero VAD 输出。
    let sum = 0;
    for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
    const rms = Math.sqrt(sum / Math.max(1, pcm.length));
    const isVoiced = rms > 300;

    if (isVoiced && !this.voiced) {
      this.buffer = [];
      this.startCb?.();
    }
    if (isVoiced) {
      this.buffer.push(pcm);
    }
    if (!isVoiced && this.voiced && this.buffer.length > 0) {
      const total = this.buffer.reduce((n, b) => n + b.length, 0);
      const merged = new Int16Array(total);
      let off = 0;
      for (const b of this.buffer) { merged.set(b, off); off += b.length; }
      this.endCb?.(merged);
      this.buffer = [];
    }
    this.voiced = isVoiced;
    this.native?.feedAudio?.(pcm);
  }

  onSpeechStart(cb: () => void): void { this.startCb = cb; }
  onSpeechEnd(cb: (segment: Int16Array) => void): void { this.endCb = cb; }
}
