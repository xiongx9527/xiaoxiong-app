/**
 * PCM 首尾淡入淡出：消除 TTS 每段开头/结尾的「哒」爆音（样本从 0 突变）。
 * 只处理 16bit PCM；淡入淡出长度 sampleRate*10ms，不超过整段的 1/4。
 */
export function fadePcmEdges(pcm: Uint8Array, sampleRate: number, bits: number): void {
  if (bits !== 16) return;
  const bytesPerSample = 2;
  const totalSamples = Math.floor(pcm.length / bytesPerSample);
  if (totalSamples < 8) return;
  // 30ms 淡入：服务端 TTS 每句开头有「哒」爆音，10ms 线性淡入压不住，
  // 用平方曲线（前段压得更狠）+ 更长窗口。淡出保持 10ms 线性即可。
  const fadeIn = Math.min(Math.floor(sampleRate * 0.03), Math.floor(totalSamples / 4));
  const fadeOut = Math.min(Math.floor(sampleRate * 0.01), Math.floor(totalSamples / 4));
  if (fadeIn < 2) return;
  const dv = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  for (let i = 0; i < fadeIn; i++) {
    const at = i * bytesPerSample;
    const r = i / fadeIn;
    dv.setInt16(at, Math.round(dv.getInt16(at, true) * r * r), true); // 平方淡入
  }
  for (let i = 0; i < fadeOut; i++) {
    const idx = totalSamples - 1 - i;
    if (idx <= fadeIn) break;
    const at = idx * bytesPerSample;
    dv.setInt16(at, Math.round(dv.getInt16(at, true) * (i / fadeOut)), true);
  }
}
