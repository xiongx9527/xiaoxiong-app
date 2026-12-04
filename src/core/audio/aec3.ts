/**
 * 软件 AEC3 回声消除（react-native-aec3）+ 麦克风采集。
 *
 * 设计目标：消除播报声对唤醒词/识别的污染，同时**不压低播放音量**。
 * 关键：不开 iOS 的 voice processing（它带 AGC 会把音量压到极小），
 * 用 AudioRecorder 采原始麦克风，再由 WebRTC AEC3 软件消除播报回声。
 *
 * 契约（aec3 要求三处缺一不可）：
 * - scheduled(samples, at)：每个远端(TTS)音频块报告播放开始时间
 * - playbackStopped(at)：打断/清空播放队列时报告
 * - process(mic)：每个麦克风帧过一遍，返回干净音频
 * now() 必须是播放时钟（AudioContext.currentTime），否则 AEC3 不 lock。
 */
import { AudioContext, AudioRecorder, AudioManager } from 'react-native-audio-api';
import { createEchoCanceller, isAvailable, type EchoCanceller } from 'react-native-aec3';
import { readAsStringAsync, EncodingType } from 'expo-file-system/legacy';

const MIC_RATE = 16000;
// AEC3 的 render 采样率：用 16k 与 TTS 输出一致（服务端 WAV 是 16k）。
const RENDER_RATE = 16000;

let context: AudioContext | null = null;
let recorder: AudioRecorder | null = null;
let canceller: EchoCanceller | null = null;
let onPcmCb: ((pcm: Int16Array) => void) | null = null;
let running = false;

/** 本模块是否真正启用（native 不可用 / 启动失败时为 false） */
export function isAec3Active(): boolean { return running && !!canceller?.isCancelling(); }

/** 诊断：AEC3 是否 lock。delayMs=12 表示 no-lock（会把近端人声当回声压掉） */
export function getAec3Diag(): string {
  if (!canceller) return 'off';
  const d = canceller.diagnostics();
  return `${d.state} lock:${d.delayMs ?? '-'} erle:${d.echoReturnLossEnhancementDb ?? '-'} bypass:${d.bypassedMs}`;
}

/** base64 → Uint8Array（RN Hermes 无 atob） */
function base64ToBytes(b64: string): Uint8Array {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const len = Math.floor(clean.length * 3 / 4);
  const out = new Uint8Array(len);
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = chars.indexOf(clean[i]);
    const b = chars.indexOf(clean[i + 1]);
    const c = chars.indexOf(clean[i + 2]);
    const d = chars.indexOf(clean[i + 3]);
    if (o < len) out[o++] = (a << 2) | (b >> 4);
    if (o < len) out[o++] = ((b & 15) << 4) | (c >> 2);
    if (o < len) out[o++] = ((c & 3) << 6) | d;
  }
  return out;
}

/** Float32 [-1,1] → Int16 [-32768,32767] */
function f32ToI16(src: Float32Array): Int16Array {
  const out = new Int16Array(src.length);
  for (let i = 0; i < src.length; i++) {
    let v = src[i];
    if (v > 1) v = 1; else if (v < -1) v = -1;
    out[i] = v < 0 ? v * 32768 : v * 32767;
  }
  return out;
}

/**
 * 启动 AEC3 麦克风采集。失败时返回 false，调用方应回退 legacy 采集。
 */
export async function startAec3Mic(onPcm: (pcm: Int16Array) => void): Promise<boolean> {
  if (running) return true;
  if (!isAvailable()) return false;
  onPcmCb = onPcm;
  try {
    // 音频会话用 default mode + mixWithOthers：播放走媒体通道，不压音量。
    // 绝不用 voiceChat / voice processing（那个会触发 AGC 压低音量）。
    AudioManager.setSystemOptions({
      ios: { category: 'playAndRecord', mode: 'default', options: ['defaultToSpeaker', 'mixWithOthers'] },
    });
    await AudioManager.setAudioSessionActivity(true);

    context = new AudioContext({ sampleRate: RENDER_RATE });
    canceller = createEchoCanceller({
      captureRate: MIC_RATE,
      renderRate: RENDER_RATE,
      now: () => context?.currentTime ?? 0,
      outputLatency: () => context?.outputLatency ?? 0,
      onFailure: () => { running = false; },
    });

    recorder = new AudioRecorder({
      // 不开 iosVoiceProcessing：保原始麦克风、不引入 AGC（音量不被压）
      iosVoiceProcessing: false,
    });
    recorder.onAudioReady(
      { sampleRate: MIC_RATE, bufferLength: MIC_RATE / 10, channelCount: 1 },
      ({ buffer }) => {
        if (!canceller || !onPcmCb) return;
        const cleaned = canceller.process(buffer.getChannelData(0), buffer.sampleRate);
        if (cleaned.length > 0) onPcmCb(f32ToI16(cleaned));
      },
    );
    await recorder.start();
    running = true;
    return true;
  } catch {
    running = false;
    canceller?.stop();
    canceller = null;
    recorder = null;
    context = null;
    return false;
  }
}

/**
 * 用与 aec3 同一个 AudioContext 播放一段远端(TTS) PCM，并在同一时钟上报告 scheduled。
 * 这样 far-end 参考与播放时钟天然对齐（aec3 才能 lock）。返回 Promise，播完 resolve。
 * 仅当 aec3 激活时使用；否则返回 false 让调用方走原来的播放器。
 */
let nextAt = 0;
let activeNodes: Set<{ stop(): void; }> = new Set();

export async function playTtsPcm(samples: Int16Array, sampleRate: number): Promise<boolean> {
  if (!canceller || !context || !running) return false;
  if (sampleRate !== RENDER_RATE) return false; // 采样率不符走原播放器
  try {
    const f32 = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) f32[i] = samples[i] / 32768;
    const buffer = context.createBuffer(1, samples.length, RENDER_RATE);
    buffer.copyToChannel(f32, 0);
    const node = context.createBufferSource();
    node.buffer = buffer;
    node.connect(context.destination);
    const at = Math.max(nextAt, context.currentTime + 0.05);
    node.start(at);
    canceller.scheduled(f32, at); // 同一时钟报告 far-end
    nextAt = at + samples.length / RENDER_RATE;
    const handle = { stop: () => { try { node.stop(); } catch { /* ignore */ } } };
    activeNodes.add(handle);
    await new Promise<void>((resolve) => {
      node.onended = () => { node.onended = null; activeNodes.delete(handle); resolve(); };
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * 从 WAV 文件读 16bit PCM（跳过 44 字节头），用同一 AudioContext 播放 + 报告 far-end。
 * 供 TTS 播放调用：aec3 激活时返回 true（已在 aec3 时钟上播放），否则 false 走原播放器。
 */
export async function playWavFileViaAec3(absPath: string): Promise<boolean> {
  if (!canceller || !context || !running) return false;
  try {
    const b64 = await readAsStringAsync(absPath, { encoding: EncodingType.Base64 });
    const bytes = base64ToBytes(b64);
    // WAV 头：'RIFF....WAVEfmt ' 至少 44 字节，data 从 44 起
    if (bytes.length < 44) return false;
    const dv = new DataView(bytes.buffer);
    const bits = dv.getUint16(34, true);
    const rate = dv.getUint32(24, true);
    if (bits !== 16 || rate !== RENDER_RATE) return false;
    const pcmBytes = bytes.subarray(44);
    const pcm = new Int16Array(pcmBytes.length / 2);
    for (let i = 0; i < pcm.length; i++) pcm[i] = dv.getInt16(44 + i * 2, true);
    return await playTtsPcm(pcm, rate);
  } catch {
    return false;
  }
}

/** 打断/清空播放队列：停掉排队的音频 + 报告 aec3（否则会误以为还在播、压住近端） */
export function stopPlaybackEcho(): void {
  if (!context) return;
  for (const n of activeNodes) n.stop();
  activeNodes.clear();
  if (canceller) canceller.playbackStopped(context.currentTime);
  nextAt = 0;
}

export async function stopAec3Mic(): Promise<void> {
  if (!running) return;
  running = false;
  try { await recorder?.stop(); } catch { /* ignore */ }
  recorder?.clearOnAudioReady();
  recorder = null;
  canceller?.stop();
  canceller = null;
  context = null;
  onPcmCb = null;
  nextAt = 0;
}
