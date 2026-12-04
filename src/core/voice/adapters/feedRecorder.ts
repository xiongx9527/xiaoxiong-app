/**
 * 诊断用：记录喂给 WS ASR 的完整麦克风 PCM，定稿时写成 WAV 供导出。
 * 用途：导出后本地跑 ASR，对比服务端结果，定位「丢字」是音频不全还是服务端识别问题。
 */
import { Paths, File } from 'expo-file-system';
import { writeAsStringAsync, EncodingType } from 'expo-file-system/legacy';

const SAMPLE_RATE = 16000;
let chunks: Int16Array[] = [];
let recording = false;
let lastPath = '';
/** 只在 debug 模式开启：非 debug 时所有调用 no-op，不影响性能 */
let enabled = false;
export function setFeedRecordEnabled(on: boolean): void { enabled = on; if (!on) { chunks = []; recording = false; } }

export function startFeedRecord(): void {
  if (!enabled) return;
  chunks = [];
  recording = true;
  lastPath = '';
}

export function pushFeedChunk(pcm: Int16Array): void {
  if (!enabled || !recording) return;
  chunks.push(pcm.slice()); // 复制，避免被 VAD/WS 复用后改动
}

/** base64 编码（RN Hermes 无 btoa） */
function bytesToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const table = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i], b1 = bytes[i + 1] ?? 0, b2 = bytes[i + 2] ?? 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += table[(n >> 18) & 63] + table[(n >> 12) & 63] +
      (i + 1 < bytes.length ? table[(n >> 6) & 63] : '=') +
      (i + 2 < bytes.length ? table[n & 63] : '=');
  }
  return out;
}

/** 定稿时把攒的 PCM 写成 WAV，返回文件路径（诊断面板显示，供导出） */
export async function finishFeedRecord(): Promise<string> {
  if (!enabled) return '';
  recording = false;
  const total = chunks.reduce((n, c) => n + c.length, 0);
  if (!total) return '';
  const wav = new Uint8Array(44 + total * 2);
  const dv = new DataView(wav.buffer);
  const ascii = (off: number, s: string) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
  ascii(0, 'RIFF'); dv.setUint32(4, 36 + total * 2, true); ascii(8, 'WAVE');
  ascii(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true); dv.setUint32(24, SAMPLE_RATE, true);
  dv.setUint32(28, SAMPLE_RATE * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  ascii(36, 'data'); dv.setUint32(40, total * 2, true);
  let off = 44;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i++) { dv.setInt16(off, c[i], true); off += 2; }
  }
  chunks = [];
  // 只保留最近一份诊断录音：先删上一份，避免 WAV 在 cache 里不断累积
  if (lastPath) {
    try { new File(Paths.cache, lastPath.split('/').pop() ?? '').delete(); } catch { /* ignore */ }
  }
  const name = `asr-feed-${Date.now()}.wav`;
  const f = new File(Paths.cache, name);
  await writeAsStringAsync(f.uri, bytesToBase64(wav.buffer), { encoding: EncodingType.Base64 });
  lastPath = f.uri;
  return f.uri;
}

export function getFeedRecordPath(): string { return lastPath; }
