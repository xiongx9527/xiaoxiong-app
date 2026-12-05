import { fadePcmEdges } from '../src/core/voice/adapters/pcmFade';

function pcmOf(samples: number[]): Uint8Array {
  const buf = new ArrayBuffer(samples.length * 2);
  const dv = new DataView(buf);
  samples.forEach((s, i) => dv.setInt16(i * 2, s, true));
  return new Uint8Array(buf);
}
function samplesOf(pcm: Uint8Array): number[] {
  const dv = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  return Array.from({ length: pcm.length / 2 }, (_, i) => dv.getInt16(i * 2, true));
}

describe('fadePcmEdges', () => {
  test('first sample becomes zero (removes click)', () => {
    const pcm = pcmOf(Array(1000).fill(10000));
    fadePcmEdges(pcm, 16000, 16);
    const out = samplesOf(pcm);
    expect(out[0]).toBe(0);
  });

  test('last sample becomes zero', () => {
    const pcm = pcmOf(Array(1000).fill(10000));
    fadePcmEdges(pcm, 16000, 16);
    const out = samplesOf(pcm);
    expect(out[out.length - 1]).toBe(0);
  });

  test('middle samples unchanged', () => {
    const pcm = pcmOf(Array(1000).fill(10000));
    fadePcmEdges(pcm, 16000, 16);
    const out = samplesOf(pcm);
    expect(out[500]).toBe(10000);
  });

  test('fade ramps up (sample 0 < sample 50 < middle)', () => {
    const pcm = pcmOf(Array(1000).fill(10000));
    fadePcmEdges(pcm, 16000, 16);
    const out = samplesOf(pcm);
    expect(out[0]).toBeLessThan(out[50]);
    expect(out[50]).toBeLessThan(out[500]);
  });

  test('skips non-16bit PCM', () => {
    const pcm = pcmOf(Array(1000).fill(10000));
    fadePcmEdges(pcm, 16000, 8);
    expect(samplesOf(pcm)[0]).toBe(10000); // 8bit 不处理（按 16bit 读取，值不变）
  });
});
