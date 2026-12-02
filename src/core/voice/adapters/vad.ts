/**
 * VAD 适配器：Silero VAD（MIT，无 Key、无遥测、无注册）。
 * sherpa-onnx 内置 VAD；如需独立库可用 @siteed/sherpa-onnx.rn 的 VAD API。
 */

import type { IVad } from '../types';
import { getVadConfig, vadThresholdMargin } from '../../vadConfig';

let vadStats = { maxRms: 0, voiced: 0, chunks: 0, submitted: 0 };
export function getVadStats(): typeof vadStats { return { ...vadStats }; }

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
  private silenceMs = 0; // 连续静音累计时长
  private voicedMs = 0;  // 本句累积说话时长（含中间停顿，超时强制提交）
  private noiseFloor = 0; // 自适应噪声基线（环境底噪）
  private voiceFrames = 0; // 连续超阈值帧数（确认语音开始）
  private bargeInMode = false; // 插话模式：播报期间提高阈值，过滤 TTS 残留回声

  constructor(private readonly options: VadOptions) {}

  setBargeInMode(on: boolean): void {
    this.bargeInMode = on;
    this.voiceFrames = 0;
    this.voiced = false;
    this.buffer = [];
  }

  async start(): Promise<void> {
    this.running = true;
    this.buffer = [];
    this.voiced = false;
    this.silenceMs = 0;
    this.voiceFrames = 0;
    this.noiseFloor = 0;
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
    // 自适应噪声基线：慢速跟踪（能升能降），只用低能量帧更新，避免被语音抬高
    if (this.noiseFloor === 0) this.noiseFloor = rms;
    else if (rms < this.noiseFloor * 1.5) this.noiseFloor = this.noiseFloor * 0.98 + rms * 0.02;
    const margin = vadThresholdMargin(); // 灵敏度决定的余量
    // 插话模式阈值 ×1.6：播报期间系统 AEC 已消除大部分回声，残留用更高阈值过滤
    const bargeFactor = this.bargeInMode ? 1.6 : 1;
    const startThreshold = Math.max(this.noiseFloor * 2 + margin, margin + 80) * bargeFactor; // 语音开始：高阈值
    const endThreshold = Math.max(this.noiseFloor * 1.4 + margin * 0.5, margin * 0.5 + 40) * bargeFactor; // 语音结束：低阈值（滞回）
    // 滞回判定：未说话时用高阈值确认开始，说话中用低阈值确认结束，避免噪音抖动
    const isVoiced = this.voiced ? rms > endThreshold : rms > startThreshold;
    vadStats.chunks++;
    if (rms > vadStats.maxRms) vadStats.maxRms = Math.round(rms);
    if (isVoiced) vadStats.voiced++;

    const chunkMs = (pcm.length / 16000) * 1000; // 本块时长
    if (isVoiced) {
      this.silenceMs = 0;
      this.voicedMs += chunkMs;
      this.voiceFrames++;
      // 插话模式需 5 帧（500ms）确认，避免 TTS 尾音/残留回声误触发
      const confirmFrames = this.bargeInMode ? 5 : 3;
      if (!this.voiced && this.voiceFrames >= confirmFrames) { this.voiced = true; this.buffer = []; this.voicedMs = 0; this.startCb?.(); }
      if (this.voiced) this.buffer.push(pcm);
    } else if (this.voiced && this.buffer.length > 0) {
      this.silenceMs += chunkMs;
      // 连续静音达到端点阈值才提交（避免说话中间的短停顿被切断）
      const cfg = getVadConfig();
      if (this.silenceMs >= cfg.endpointMs || this.voicedMs > cfg.maxSpeechMs) {
        const total = this.buffer.reduce((n, b) => n + b.length, 0);
        const merged = new Int16Array(total);
        let off = 0;
        for (const b of this.buffer) { merged.set(b, off); off += b.length; }
        vadStats.submitted++;
        this.endCb?.(merged);
        this.buffer = [];
      }
    }
    if (!isVoiced) this.voiceFrames = 0;
    // 静音超时后回到未说话状态（等待下一次高阈值确认）
    if (this.voiced && this.silenceMs >= getVadConfig().endpointMs) this.voiced = false;
    this.native?.feedAudio?.(pcm);
  }

  onSpeechStart(cb: () => void): void { this.startCb = cb; }
  onSpeechEnd(cb: (segment: Int16Array) => void): void { this.endCb = cb; }
}
