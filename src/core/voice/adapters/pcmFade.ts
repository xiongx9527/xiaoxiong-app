/**
 * PCM 首尾淡入淡出：消除 TTS 每段开头/结尾的「哒」爆音（样本从 0 突变）。
 * 只处理 16bit PCM；淡入淡出长度 sampleRate*10ms，不超过整段的 1/4。
 */
export function fadePcmEdges(pcm: Uint8Array, sampleRate: number, bits: number): void {
  if (bits !== 16) return;
  const bytesPerSample = 2;
  const totalSamples = Math.floor(pcm.length / bytesPerSample);
  if (totalSamples < 8) return;
  const fade = Math.min(Math.floor(sampleRate * 0.01), Math.floor(totalSamples / 4));
  if (fade < 2) return;
  const dv = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  // 淡入：前 fade 个样本线性从 0 升到原值
  for (let i = 0; i < fade; i++) {
    const at = i * bytesPerSample;
    dv.setInt16(at, Math.round(dv.getInt16(at, true) * (i / fade)), true);
  }
  // 淡出：后 fade 个样本线性从原值降到 0
  for (let i = 0; i < fade; i++) {
    const idx = totalSamples - 1 - i;
    if (idx <= fade) break;
    const at = idx * bytesPerSample;
    dv.setInt16(at, Math.round(dv.getInt16(at, true) * (i / fade)), true);
  }
}
