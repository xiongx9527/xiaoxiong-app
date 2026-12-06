/**
 * show_data_list 工具的核心逻辑测试：payload 解析、items 提取、style 白名单。
 * TDD：先写失败测试，再实现。
 */
// i18n → storage → AsyncStorage 在 jest 下需要 mock（RN preset 未提供原生模块）
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(() => Promise.resolve(null)),
  setItem: jest.fn(() => Promise.resolve()),
}));

import { createShowDataListTool, setDataListEmitter, type DataListPayload } from '../src/core/tools/dataListTool';

describe('show_data_list tool', () => {
  let emitted: DataListPayload[] = [];

  beforeEach(() => {
    emitted = [];
    setDataListEmitter(p => emitted.push(p));
  });

  test('parses payload JSON string and emits items with scene', async () => {
    const tool = createShowDataListTool();
    const payload = JSON.stringify({
      scene: 'deals',
      items: [
        { title: 'BOSE 耳机 800元', link: 'https://www.smzdm.com/p/1/' },
        { title: '猫粮' },
      ],
    });
    const result = await (tool.call as (args: { payload: unknown }) => Promise<string>)({ payload });

    expect(result).toContain('2');
    expect(emitted).toHaveLength(1);
    expect(emitted[0].scene).toBe('deals');
    expect(emitted[0].items).toHaveLength(2);
    expect(emitted[0].items[0]).toEqual({ title: 'BOSE 耳机 800元', link: 'https://www.smzdm.com/p/1/' });
    expect(emitted[0].items[1]).toEqual({ title: '猫粮' });
  });

  test('passes skill-provided title through so panel does not show fallback "数据列表"', async () => {
    const tool = createShowDataListTool();
    const payload = {
      title: '今日好价 · 耳机',
      scene: 'deals',
      items: [{ title: 'BOSE 耳机 800元', link: 'https://www.smzdm.com/p/1/' }],
    };
    await (tool.call as (args: { payload: unknown }) => Promise<string>)({ payload });

    expect(emitted[0].title).toBe('今日好价 · 耳机');
  });

  test('omits title when skill does not provide one (panel falls back)', async () => {
    const tool = createShowDataListTool();
    await (tool.call as (args: { payload: unknown }) => Promise<string>)({
      payload: { items: [{ title: 'x' }] },
    });

    expect(emitted[0].title).toBeUndefined();
  });

  test('invalid JSON does not emit and returns a short confirmation', async () => {
    const tool = createShowDataListTool();
    const result = await (tool.call as (args: { payload: unknown }) => Promise<string>)({ payload: 'not json' });

    expect(emitted).toHaveLength(0);
    expect(typeof result).toBe('string');
    expect(result.length).toBeLessThan(40);
  });

  test('filters style by whitelist: keeps valid hex/url/compact, drops invalid', async () => {
    const tool = createShowDataListTool();
    const payload = {
      scene: 'deals',
      items: [{ title: 'x' }],
      style: {
        accent: '#ff8c42',
        icon: 'https://example.com/i.png',
        compact: true,
        evil: 'drop-me',
      },
    };
    await (tool.call as (args: { payload: unknown }) => Promise<string>)({ payload });

    expect(emitted[0].style).toEqual({
      accent: '#ff8c42',
      icon: 'https://example.com/i.png',
      compact: true,
    });
    expect((emitted[0].style as Record<string, unknown>).evil).toBeUndefined();
  });

  test('drops invalid style values (non-hex accent, non-http icon)', async () => {
    const tool = createShowDataListTool();
    const payload = {
      items: [{ title: 'x' }],
      style: { accent: 'red', icon: 'javascript:alert(1)', compact: false },
    };
    await (tool.call as (args: { payload: unknown }) => Promise<string>)({ payload });

    expect(emitted[0].style).toEqual({ compact: false });
  });
});
