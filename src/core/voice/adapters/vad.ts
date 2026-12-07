/**
 * VAD 适配器：Silero VAD（MIT，无 Key、无遥测、无注册）。
 * sherpa-onnx 内置 VAD；如需独立库可用 @siteed/sherpa-onnx.rn 的 VAD API。
 */

import type { IVad } from '../types';
import { getVadConfig, getVadThresholdParams } from '../../vadConfig';
import { PCM_SAMPLE_RATE } from '../constants';

let vadStats = { maxRms: 0, voiced: 0, chunks: 0, submitted: 0, droppedShort: 0 };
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
  private segmentVoicedMs = 0; // 本定稿段的实际说话时长（不含尾随静音），用于最短语音段过滤
  private noiseFloor = 0; // 自适应噪声基线（环境底噪）
  private voiceFrames = 0; // 连续超阈值帧数（确认语音开始）
  private bargeInMode = false; // 插话模式：播报期间提高阈值，过滤 TTS 残留回声
  /** 停顿时间：静音这么久判定为「句内停顿」，继续攒音频、不提交。 */
  private static readonly PAUSE_MS = 600;
  /** 提交时间：静音这么久判定为「说完了」，定稿整句给 ASR/LLM。必须 > 停顿时间(600ms)。 */
  private static readonly SUBMIT_MS = 1000;
  /** 切段暂存 + 多段合并：切断的音频段先存这里，期间又开口就接回合并；到 SUBMIT_MS 才定稿。 */
  private pendingSegment: Int16Array[] = [];
  private mergeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: VadOptions) {}

  setBargeInMode(on: boolean): void {
    this.bargeInMode = on;
    this.voiceFrames = 0;
    this.voiced = false;
    this.buffer = [];
    this.clearSegments();
  }

  private clearSegments(): void {
    this.pendingSegment = [];
    if (this.mergeTimer) { clearTimeout(this.mergeTimer); this.mergeTimer = null; }
  }

  /** 新一轮开始前重置：清掉上一轮残留的 buffer/定稿计时/状态，避免影响本轮识别 */
  reset(): void {
    this.buffer = [];
    this.clearSegments();
    this.voiced = false;
    this.silenceMs = 0;
    this.voicedMs = 0;
    this.segmentVoicedMs = 0;
    this.voiceFrames = 0;
  }

  async start(): Promise<void> {
    this.running = true;
    this.buffer = [];
    this.clearSegments();
    this.voiced = false;
    this.silenceMs = 0;
    this.segmentVoicedMs = 0;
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
    // 插话模式阈值 ×1.6：播报期间系统 AEC 已消除大部分回声，残留用更高阈值过滤
    const bargeFactor = this.bargeInMode ? 1.6 : 1;
    // 灵敏度档位一次决定 margin/底噪倍数/下限（设置页只用一个"灵敏度"设置）
    const { margin, noiseFactor, floor } = getVadThresholdParams();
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

    const chunkMs = (pcm.length / PCM_SAMPLE_RATE) * 1000; // 本块时长
    if (isVoiced) {
      // 停顿切断后又开口：立即接回暂存段并取消定稿 timer，不等 3 帧确认。
      // 否则 mergeTimer（600ms 切后仅剩 400ms）先 finalize，把"各班各科"这类后半句截掉。
      if (this.pendingSegment.length && this.mergeTimer) {
        clearTimeout(this.mergeTimer);
        this.mergeTimer = null;
        this.buffer = [...this.pendingSegment, ...this.buffer];
        this.pendingSegment = [];
        this.silenceMs = 0;
      }
      // 只有确认说话（voiced）才清零静音计时。未确认的单帧噪音（isVoiced=true 但 voiced=false）
      // 必须继续累加 silenceMs，否则静音计时冻结、submitSegment 永不触发 → buffer 无限积压
      // （真机实测 buf 攒到 32708 帧、识别困难）。
      if (this.voiced) this.silenceMs = 0;
      else this.silenceMs += chunkMs; // 未确认：按静音累加，让积压段尽快提交
      this.voicedMs += chunkMs;
      this.segmentVoicedMs += chunkMs;
      this.voiceFrames++;
      // 确认语音需连续 5 帧（500ms）：3 帧（300ms）太短，唤醒后「我在」尾音/环境杂音
      // 很容易连续 3 帧超阈值被当成说话 → ASR 识别成「我。」。插话模式同样 5 帧。
      const confirmFrames = 5;
      if (!this.voiced && this.voiceFrames >= confirmFrames) {
        // 停顿切断过：把暂存段接回 buffer，合并成完整一句，不分段给 LLM
        if (this.pendingSegment.length) {
          this.buffer = [...this.pendingSegment, ...this.buffer];
          this.pendingSegment = [];
          if (this.mergeTimer) { clearTimeout(this.mergeTimer); this.mergeTimer = null; }
        }
        // 不清空 buffer：确认前的超阈值帧（如「今」）已在里面，清掉会丢开头。
        this.voiced = true; this.voicedMs = 0; this.startCb?.();
      }
      // 确认说话后所有帧都进 buffer（含超阈值帧和静音帧）：
      // 之前只 push isVoiced 帧，确认后的静音帧不进 buffer，导致 buffer 空、静音提交分支
      // （要求 buffer.length>0）永不触发 → voiced 卡住、不给 LLM。
      if (this.voiced || isVoiced) {
        // 未确认（voiced=false）时零星噪音帧不进 buffer：否则 buffer 无限积压、识别困难。
        // 真实语音开头前 3 帧会进 buffer（voiceFrames 确认前也 push），不丢字。
        if (this.voiced || this.buffer.length < 30) this.buffer.push(pcm);
        // 兜底：确认说话后若持续说话/噪音抖动，静音窗口会被反复清零、永不 submit。
        // 超过 3s 强制提交，保证 speechEnd 一定触发。
        if (this.voiced && this.voicedMs >= 3000) this.submitSegment();
      }
    } else {
      // 静音帧：buffer 有内容就继续攒（保持音频连续）；buffer 空也要累加 silenceMs，
      // 否则 speechStart 后 buffer 被清空 → silenceMs 卡住 → submitSegment/finalize 永不触发
      // → speechActive 卡 true → idleExit「还在吗」永不计时。
      if (this.buffer.length > 0) this.buffer.push(pcm);
      this.silenceMs += chunkMs;
      // 静音 < PAUSE_MS：短停顿，只攒不切。
      // PAUSE_MS ≤ 静音 < SUBMIT_MS：切断（暂存 buffer），期间又开口会接回合并。
      if (this.silenceMs >= SileroVad.PAUSE_MS && !this.mergeTimer) this.submitSegment();
    }
    if (!isVoiced) {
      this.voiceFrames = 0;
      // 确认前不清 buffer：说话开头的爆破音间隙（「天」气）会让单帧能量低于阈值，
      // 清 buffer 就丢字。开头帧全部保留，噪音由服务端 VAD 过滤。
    }
    // 静音超时后回到未说话状态（等待下一次高阈值确认）
    // 必须配对触发 speechEnd：否则上层 speechActive 卡 true → idleExit「还在吗」永不计时。
    if (this.voiced && this.silenceMs >= SileroVad.SUBMIT_MS) {
      this.voiced = false;
      if (this.buffer.length === 0 && this.pendingSegment.length === 0 && !this.mergeTimer) {
        this.silenceMs = 0;
        this.endCb?.(new Int16Array(0));
      }
    }
    this.native?.feedAudio?.(pcm);
    // 返回「可能是人声」：已确认说话中，或当前帧超阈值就喂（不丢开头的「你好」）。
    // 干扰过滤主要靠 device-playing 门控 + echo guard，不靠这里卡帧数（否则丢字）。
    return this.voiced || isVoiced;
  }

  /** 切断：静音到 PAUSE_MS 时把 buffer 暂存，启动 mergeTimer；
   *  期间又开口 → 接回合并（见 isVoiced 分支）；到 SUBMIT_MS 没再开口 → 定稿整句。 */
  private submitSegment(): void {
    // speechStart 已触发但 buffer 空（语音段被清空/从未攒到帧）：必须照样复位 voiced 并触发
    // speechEnd，否则上层 speechActive 永久卡 true → idleExit「还在吗」永不计时、识别链路卡住。
    if (this.buffer.length === 0 && this.pendingSegment.length === 0) {
      if (this.voiced) {
        this.voiced = false;
        this.voiceFrames = 0;
        this.silenceMs = 0;
        this.endCb?.(new Int16Array(0)); // 空段：上层识别会判空并回听态
      }
      return;
    }
    this.pendingSegment = this.pendingSegment.concat(this.buffer);
    this.buffer = [];
    this.voiced = false;
    this.voicedMs = 0;
    this.voiceFrames = 0;
    if (this.mergeTimer) clearTimeout(this.mergeTimer);
    // 从切断时刻到 SUBMIT_MS 还有 (SUBMIT_MS - silenceMs)，到点定稿
    const remaining = Math.max(100, SileroVad.SUBMIT_MS - this.silenceMs);
    this.mergeTimer = setTimeout(() => {
      this.mergeTimer = null;
      this.finalizeSegment();
    }, remaining);
  }

  /** 定稿：把暂存的所有段拼成完整一句，交给 session 送 ASR/LLM */
  private finalizeSegment(): void {
    if (!this.pendingSegment.length) return;
    const seg = this.pendingSegment;
    this.pendingSegment = [];
    this.silenceMs = 0;
    const total = seg.reduce((n, b) => n + b.length, 0);
    // 极短段多是环境杂音/呼吸被误触发，ASR 会识别成「嗯/我」等碎片。
    // 用实际说话时长（不含尾随静音）判断；不足配置阈值就丢弃、不送 ASR。
    // 仍发空段复位上层 speechActive，避免卡住。
    const minSpeechMs = getVadConfig().minSpeechMs;
    const spokenMs = this.segmentVoicedMs;
    this.segmentVoicedMs = 0;
    if (minSpeechMs > 0 && spokenMs < minSpeechMs) {
      vadStats.droppedShort++;
      this.endCb?.(new Int16Array(0));
      return;
    }
    const merged = new Int16Array(total);
    let off = 0;
    for (const b of seg) { merged.set(b, off); off += b.length; }
    vadStats.submitted++;
    this.endCb?.(merged);
  }

  onSpeechStart(cb: () => void): void { this.startCb = cb; }
  onSpeechEnd(cb: (segment: Int16Array) => void): void { this.endCb = cb; }
}
