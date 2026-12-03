/**
 * 麦克风实时 PCM 采集（legacy AudioQueue）。
 *
 * 不使用 AEC：实测 AEC（voice processing）会把播放音量压到极小，且播报期打断并未真正
 * 实现。现在改为纯采集，播报音量正常；插话/打断靠播报间隙的 VAD 检测。
 * 输出 16kHz / 16bit / mono PCM，喂给 KWS/VAD。
 */
import MicStream from 'react-native-microphone-stream';

let started = false;
let chunkCount = 0;
let lastPcmLen = 0;
let lastRms = 0;
export function getMicStats(): { chunks: number; lastLen: number; started: boolean; rms: number } {
  return { chunks: chunkCount, lastLen: lastPcmLen, started, rms: lastRms };
}
/** 计算一帧 PCM 的 RMS 电平（诊断采集是否有声） */
function frameRms(pcm: Int16Array): number {
  let sum = 0;
  for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
  return Math.round(Math.sqrt(sum / Math.max(1, pcm.length)));
}

/** 保留导出以兼容调用方（playerSetup 用它决定是否切换播放会话）；永远 false = 不碰 AEC */
export function isAecActive(): boolean { return false; }

let legacyListener: { remove: () => void } | null = null;

export async function startMic(onPcm: (pcm: Int16Array) => void, _useAec = false): Promise<boolean> {
  try {
    MicStream.init({
      bufferSize: 1600,
      sampleRate: 16000,
      bitsPerChannel: 16,
      channelsPerFrame: 1,
    });
    legacyListener?.remove();
    legacyListener = MicStream.addListener((data: unknown) => {
      let pcm: Int16Array;
      if (data instanceof Int16Array) pcm = data;
      else if (data instanceof Uint8Array) pcm = new Int16Array(data.buffer);
      else if (Array.isArray(data)) pcm = Int16Array.from(data as number[]);
      else return;
      if (pcm.length) { chunkCount++; lastPcmLen = pcm.length; lastRms = frameRms(pcm); onPcm(pcm); }
    });
    MicStream.start();
    started = true;
    return true;
  } catch {
    return false;
  }
}

export function stopMic(): void {
  if (!started) return;
  try { MicStream.stop(); } catch { /* ignore */ }
  legacyListener?.remove();
  legacyListener = null;
  started = false;
}

export const isMicRunning = () => started;
