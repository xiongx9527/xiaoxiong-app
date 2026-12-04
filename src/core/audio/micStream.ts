/**
 * 麦克风实时 PCM 采集（legacy AudioQueue 纯采集）。
 *
 * 不用 AEC：iOS 平台 voice processing 会压低播放音量；aec3 软件方案实测 no-lock
 * （lock:12/erle:0.18）会把近端人声当回声压掉、识别严重丢字。故纯采集，
 * 音量与识别优先，播报期打断放弃（靠播报间隙）。输出 16kHz / 16bit / mono PCM。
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

/** 播放会话是否被 AEC 独占（playerSetup 用它决定是否切换会话）。aec3 用 default mode，不独占，恒 false。 */
export function isAecActive(): boolean { return false; }

let legacyListener: { remove: () => void } | null = null;

function onFrame(pcm: Int16Array, onPcm: (pcm: Int16Array) => void): void {
  if (pcm.length) { chunkCount++; lastPcmLen = pcm.length; lastRms = frameRms(pcm); onPcm(pcm); }
}

/** 启动 legacy 采集（aec3 不可用时的回退） */
function startLegacy(onPcm: (pcm: Int16Array) => void): boolean {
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
      onFrame(pcm, onPcm);
    });
    MicStream.start();
    started = true;
    return true;
  } catch {
    return false;
  }
}

export async function startMic(onPcm: (pcm: Int16Array) => void, _useAec = false): Promise<boolean> {
  // 不用 aec3：实测 no-lock（lock:12 / erle:0.18），会把近端人声当回声压掉 → 识别丢字。
  // aec3 依赖平台 voice processing（会压低音量），与「音量正常」的底线冲突。
  // 直接用 legacy 采集：音量正常、识别正常。
  return startLegacy(onPcm);
}

export function stopMic(): void {
  if (!started) return;
  try { MicStream.stop(); } catch { /* ignore */ }
  legacyListener?.remove();
  legacyListener = null;
  started = false;
}

export const isMicRunning = () => started;
