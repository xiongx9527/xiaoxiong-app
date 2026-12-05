/**
 * DataListPanel 的场景样式解析：白名单样式表 + 默认回退 + 可选 style 覆盖。
 * TDD：先写失败测试。
 */
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(() => Promise.resolve(null)),
  setItem: jest.fn(() => Promise.resolve()),
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(() => Promise.resolve()) }));
jest.mock('react-native-webview', () => ({ WebView: () => null }));

import { resolveSceneStyle } from '../src/ui/DataListPanel';

describe('resolveSceneStyle', () => {
  test('known scene uses its preset style', () => {
    expect(resolveSceneStyle('deals', undefined).accent).toBe('#ff8c42');
  });

  test('unknown scene falls back to default style', () => {
    const style = resolveSceneStyle('unknown-scene', undefined);
    expect(style.accent).toBe('#5b8cff');
  });

  test('missing scene falls back to default style', () => {
    expect(resolveSceneStyle(undefined, undefined).accent).toBe('#5b8cff');
  });

  test('payload style overrides the preset accent', () => {
    expect(resolveSceneStyle('deals', { accent: '#00ff00' }).accent).toBe('#00ff00');
  });

  test('payload style fills in fields the preset lacks', () => {
    const style = resolveSceneStyle('deals', { icon: 'https://example.com/i.png', compact: true });
    expect(style.icon).toBe('https://example.com/i.png');
    expect(style.compact).toBe(true);
  });
});
