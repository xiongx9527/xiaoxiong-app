/**
 * 麦克风实时 PCM 采集（react-native-microphone-stream）。
 * 输出 16kHz 单声道 SInt16，喂给 KWS/VAD。
 */
import MicStream from 'react-native-microphone-stream';

let started = false;
let chunkCount = 0;
let lastPcmLen = 0;
export function getMicStats(): { chunks: number; lastLen: number; started: boolean } {
  return { chunks: chunkCount, lastLen: lastPcmLen, started };
}
let listener: { remove: () => void } | null = null;

export async function startMic(onPcm: (pcm: Int16Array) => void): Promise<boolean> {
  try {
    MicStream.init({
      bufferSize: 1600,      // 100ms @16k
      sampleRate: 16000,
      bitsPerChannel: 16,
      channelsPerFrame: 1,
    });
    listener?.remove();
    listener = MicStream.addListener((data: unknown) => {
      // iOS 实际发 number[]（NSNumber 数组），Android 可能发 Uint8Array/Int16Array
      let pcm: Int16Array;
      if (data instanceof Int16Array) pcm = data;
      else if (data instanceof Uint8Array) pcm = new Int16Array(data.buffer);
      else if (Array.isArray(data)) pcm = Int16Array.from(data as number[]);
      else return;
      if (pcm.length) { chunkCount++; lastPcmLen = pcm.length; onPcm(pcm); }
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
  listener?.remove();
  listener = null;
  started = false;
}

export const isMicRunning = () => started;
