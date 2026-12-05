/**
 * TTS 首段 5 字切分：不能把数字/小数点切开，否则「7.9」被播成「七点…九度」。
 */
jest.mock('expo-file-system', () => ({ Paths: { bundle: { uri: '' }, document: { uri: '' } } }));

import { firstSegmentCut } from '../src/core/voice/modelPaths';

function cut(text: string, want = 5): [string, string] {
  const chars = [...text];
  const n = firstSegmentCut(chars, want);
  return [chars.slice(0, n).join(''), chars.slice(n).join('')];
}

describe('firstSegmentCut', () => {
  it('切点落在小数点后时不切开数字', () => {
    // 「温度是7.9度」5 字切点正好在 "7." 之后
    expect(cut('温度是7.9度')).toEqual(['温度是', '7.9度']);
  });

  it('数字完整落在首段内时正常切 5 字', () => {
    expect(cut('气温7.9度')).toEqual(['气温7.9', '度']);
  });

  it('纯中文正常切 5 字', () => {
    expect(cut('你好世界啊')).toEqual(['你好世界啊', '']);
  });

  it('整数完整落在首段内时不切数字', () => {
    expect(cut('温度是79度左右')).toEqual(['温度是79', '度左右']);
  });

  it('拼接后不丢字', () => {
    const samples = ['温度是7.9度', '气温7.9度', '今天7.9度很冷', '7.9999', '零下7.9度'];
    for (const s of samples) {
      const [a, b] = cut(s);
      expect(a + b).toBe(s);
      expect([...a].length).toBeGreaterThan(0);
    }
  });
});
