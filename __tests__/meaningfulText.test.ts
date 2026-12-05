import { hasMeaningfulText } from '../src/core/session/textFilter';

describe('hasMeaningfulText', () => {
  test('rejects punctuation-only text', () => {
    expect(hasMeaningfulText('。。。，、！？')).toBe(false);
  });

  test('rejects whitespace and empty', () => {
    expect(hasMeaningfulText('   ')).toBe(false);
    expect(hasMeaningfulText('')).toBe(false);
  });

  test('accepts Chinese text', () => {
    expect(hasMeaningfulText('今天天气怎么样')).toBe(true);
  });

  test('accepts text with punctuation but real content', () => {
    expect(hasMeaningfulText('你好，小熊！')).toBe(true);
  });

  test('accepts ASCII letters and digits', () => {
    expect(hasMeaningfulText('hello 123')).toBe(true);
  });
});
