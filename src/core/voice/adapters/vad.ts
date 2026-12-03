/**
 * VAD 适配器：Silero VAD（MIT，无 Key、无遥测、无注册）。
 * sherpa-onnx 内置 VAD；如需独立库可用 @siteed/sherpa-onnx.rn 的 VAD API。
 */

import type { IVad } from '../types';
import { getVadConfig, vadThresholdMargin, getVadThresholdParams } from '../../vadConfig';

let vadStats = { maxRms: 0, voiced: 0, chunks: 0, submitted: 0 };
export function getVadStats(): typeof vadStats { return { ...vadStats }; }
/** 调试：当前 VAD 内部状态 */
let vadDebug = { isVoiced: false, bufferFrames: 0, silenceMs: 0, voicedMs: 0, noiseFloor: 0, startThreshold: 0 };
export function getVadDebug(): typeof vadDebug { return { ...vadDebug }; }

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
  /** 合并窗口：一个人说话中间思考停顿时，VAD 会切成两段。段提交后先暂存，
   *  若窗口内又说话，把两段合并成一段，避免「今天…天气怎么样」被当成两句。
   *  时长要覆盖「端点静音后的停顿 + 重新开口确认 3 帧(约300ms)」。
   *  实测 1800ms 仍会把「今天…（停顿约1s）…天气怎么样」切成两句，后半句在下一轮
   *  thinking 阶段被丢弃；加大到 4000ms，容忍自然的句内思考停顿。 */
  private static readonly MERGE_WINDOW_MS = 4000;
  private pendingSegment: Int16Array[] = [];
  private mergeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: VadOptions) {}

  setBargeInMode(on: boolean): void {
    this.bargeInMode = on;
    this.voiceFrames = 0;
    this.voiced = false;
    this.buffer = [];
    this.pendingSegment = [];
    if (this.mergeTimer) { clearTimeout(this.mergeTimer); this.mergeTimer = null; }
  }

  async start(): Promise<void> {
    this.running = true;
    this.buffer = [];
    this.pendingSegment = [];
    if (this.mergeTimer) { clearTimeout(this.mergeTimer); this.mergeTimer = null; }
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

  feedAudio(pcm: Int16Array): boolean {
    if (!this.running) return false;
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
    // 底噪倍数与下限可配（设置页 VAD 组），默认 2.8 / 50：
    // 倍数越高越能挡远处人声，下限越低越容易识别轻声，按环境调。
    const { noiseFactor, floor } = getVadThresholdParams();
    const startThreshold = Math.max(this.noiseFloor * noiseFactor + margin, margin + floor) * bargeFactor; // 语音开始：高阈值
    const endThreshold = Math.max(this.noiseFloor * 1.4 + margin * 0.5, margin * 0.5 + 20) * bargeFactor; // 语音结束：低阈值（滞回）
    // 滞回判定：未说话时用高阈值确认开始，说话中用低阈值确认结束，避免噪音抖动
    const isVoiced = this.voiced ? rms > endThreshold : rms > startThreshold;
    vadDebug = {
      isVoiced: this.voiced, bufferFrames: this.buffer.length,
      silenceMs: Math.round(this.silenceMs), voicedMs: Math.round(this.voicedMs),
      noiseFloor: Math.round(this.noiseFloor), startThreshold: Math.round(startThreshold),
    };
    vadStats.chunks++;
    if (rms > vadStats.maxRms) vadStats.maxRms = Math.round(rms);
    if (isVoiced) vadStats.voiced++;

    const chunkMs = (pcm.length / 16000) * 1000; // 本块时长
    const cfg = getVadConfig();
    if (isVoiced) {
      this.silenceMs = 0;
      this.voicedMs += chunkMs;
      this.voiceFrames++;
      // 插话模式需 5 帧（500ms）确认，避免 TTS 尾音/残留回声误触发
      const confirmFrames = this.bargeInMode ? 5 : 3;
      if (!this.voiced && this.voiceFrames >= confirmFrames) {
        // 若上一段还在合并窗口内（思考停顿后继续说），把它接回来一起识别
        if (this.pendingSegment.length) {
          this.buffer = [...this.pendingSegment, ...this.buffer];
          this.pendingSegment = [];
          if (this.mergeTimer) { clearTimeout(this.mergeTimer); this.mergeTimer = null; }
        }
        // 不清空 buffer：确认前的超阈值帧（如「今」）已在里面，清掉会丢开头。
        this.voiced = true; this.voicedMs = 0; this.startCb?.();
      }
      // 所有超阈值帧都进 buffer（包括确认前的开头帧），避免 HTTP 兜底时丢字
      if (isVoiced) {
        this.buffer.push(pcm);
        // 强制超时提交：持续说话（无静音）时也必须提交，否则 buffer 无限累积，
        // 服务端会拒绝超过 120s 的音频。原逻辑只在静音分支检查，导致 24 分钟超长音频。
        if (this.voicedMs > cfg.maxSpeechMs) this.submitSegment();
      }
    } else if (this.voiced && this.buffer.length > 0) {
      this.silenceMs += chunkMs;
      // 连续静音达到端点阈值才提交（避免说话中间的短停顿被切断）
      if (this.silenceMs >= cfg.endpointMs) this.submitSegment();
    }
    if (!isVoiced) {
      this.voiceFrames = 0;
      // 尚未确认说话时的静音：丢弃确认前暂存的帧，避免短暂噪音污染下一段
      if (!this.voiced) this.buffer = [];
    }
    // 静音超时后回到未说话状态（等待下一次高阈值确认）
    if (this.voiced && this.silenceMs >= getVadConfig().endpointMs) this.voiced = false;
    this.native?.feedAudio?.(pcm);
    // 返回「可能是人声」：已确认说话中，或当前帧超阈值就喂（不丢开头的「你好」）。
    // 干扰过滤主要靠 device-playing 门控 + echo guard，不靠这里卡帧数（否则丢字）。
    return this.voiced || isVoiced;
  }

  /** 提交语音段：先暂存合并窗口，期间又说话则与上一段合并；超时才真正提交 */
  private submitSegment(): void {
    if (this.buffer.length === 0) return;
    this.pendingSegment = this.pendingSegment.concat(this.buffer);
    this.buffer = [];
    this.voiced = false;
    this.voicedMs = 0;
    this.silenceMs = 0;
    this.voiceFrames = 0;
    if (this.mergeTimer) clearTimeout(this.mergeTimer);
    this.mergeTimer = setTimeout(() => {
      this.mergeTimer = null;
      const seg = this.pendingSegment;
      this.pendingSegment = [];
      if (!seg.length) return;
      const total = seg.reduce((n, b) => n + b.length, 0);
      const merged = new Int16Array(total);
      let off = 0;
      for (const b of seg) { merged.set(b, off); off += b.length; }
      vadStats.submitted++;
      this.endCb?.(merged);
    }, SileroVad.MERGE_WINDOW_MS);
  }

  onSpeechStart(cb: () => void): void { this.startCb = cb; }
  onSpeechEnd(cb: (segment: Int16Array) => void): void { this.endCb = cb; }
}
