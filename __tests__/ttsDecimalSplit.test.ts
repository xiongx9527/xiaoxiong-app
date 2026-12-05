/**
 * 按句播报切分：小数点不能被当成句号切开。
 * RnAiHandler 的 splitSentences 漏掉小数点保护，"23.5" 被切成 "23." + "5"，
 * TTS 读成「二十三 五」而不是「二十三点五」。
 */
jest.mock('expo-file-system', () => ({ Paths: { bundle: { uri: '' }, document: { uri: '' } } }));

import { splitEndSentences } from '../src/core/voice/modelPaths';

describe('splitEndSentences', () => {
  it('小数不切开', () => {
    expect(splitEndSentences('温度是23.5度。')).toEqual(['温度是23.5度。']);
    expect(splitEndSentences('一共3.5公斤。')).toEqual(['一共3.5公斤。']);
  });

  it('多位小数不切开', () => {
    expect(splitEndSentences('圆周率3.14159。')).toEqual(['圆周率3.14159。']);
  });

  it('小数点后接句子仍正常断句', () => {
    expect(splitEndSentences('温度是23.5度。明天再看看。')).toEqual([
      '温度是23.5度。',
      '明天再看看。',
    ]);
  });

  it('英文句号照常断句', () => {
    expect(splitEndSentences('The temp is 23.5 degrees. Next one.')).toEqual([
      'The temp is 23.5 degrees.',
      'Next one.',
    ]);
  });

  it('流式增量：数字后刚到小数点时保留在 buffer 不提前播', () => {
    // 第一次 delta 只到 "23."，此时不能切出 "温度是23."
    expect(splitEndSentences('温度是23.')).toEqual(['温度是23.']);
    // 下个 delta 补齐 "5度。" 后整体切分，小数仍完整
    expect(splitEndSentences('温度是23.5度。')).toEqual(['温度是23.5度。']);
  });

  it('拼接后不丢字', () => {
    for (const s of ['温度是23.5度。', '圆周率3.14159。', '价格12.8元，很划算。']) {
      expect(splitEndSentences(s).join('').replace(/\s/g, '')).toBe(s.replace(/\s/g, ''));
    }
  });
});
