/**
 * 麦克风实时 PCM 采集。
 *
 * iOS 用 AecMic（AVAudioEngine + voice processing，系统级 AEC），
 * 从源头把扬声器播报声从麦克风信号里抵消——避免播报声被识别成指令。
 * 输出 16kHz / 16bit / mono PCM，喂给 KWS/VAD。
 */
import { Platform } from 'react-native';
import AecMic from 'aec-mic';
import MicStream from 'react-native-microphone-stream';

let started = false;
let chunkCount = 0;
let lastPcmLen = 0;
export function getMicStats(): { chunks: number; lastLen: number; started: boolean } {
  return { chunks: chunkCount, lastLen: lastPcmLen, started };
}

let aecListener: { remove: () => void } | null = null;
let legacyListener: { remove: () => void } | null = null;

/** base64 → Int16Array（小端） */
function base64ToPcm(b64: string): Int16Array {
  const atobFn = (globalThis as { atob?: (s: string) => string }).atob;
  const binary = atobFn ? atobFn(b64) : '';
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = binary.charCodeAt(i);
  return new Int16Array(bytes.buffer);
}

export async function startMic(onPcm: (pcm: Int16Array) => void, useAec = false): Promise<boolean> {
  try {
    // iOS + AEC 可用：用 AVAudioEngine voice-processing 麦克风
    if (Platform.OS === 'ios' && useAec) {
      aecListener?.remove();
      aecListener = AecMic.addListener('onPcm', (e: { pcm?: string }) => {
        if (!e.pcm) return;
        const pcm = base64ToPcm(e.pcm);
        if (pcm.length) { chunkCount++; lastPcmLen = pcm.length; onPcm(pcm); }
      });
      await AecMic.start(1600); // 100ms @16k
      started = true;
      return true;
    }
    // 回退：react-native-microphone-stream（AudioQueue，无 AEC）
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
  try { AecMic.stop(); } catch { /* ignore */ }
  try { MicStream.stop(); } catch { /* ignore */ }
  aecListener?.remove();
  legacyListener?.remove();
  aecListener = null;
  legacyListener = null;
  started = false;
}

export const isMicRunning = () => started;
