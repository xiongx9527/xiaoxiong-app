/**
 * open_link 确认弹窗：
 * - 工具秒回不阻塞 LLM（避免 12s 超时），弹框仅提示、不等待用户点击
 * - LLM 重复调用只弹一次框
 * - 点「打开」才真正 emit 链接给 App WebView
 */
const mockAlert = jest.fn((..._args: unknown[]) => undefined);
jest.mock('react-native', () => ({
  Alert: { alert: (...args: unknown[]) => mockAlert(...args) },
}));
jest.mock('../src/core/i18n', () => ({
  t: (key: string) => key,
  getLocale: () => 'zh',
}));

import { createOpenLinkTool, resetOpenLinkDialog, setOpenLinkEmitter } from '../src/core/tools/openLinkTool';

function buttons(): Array<{ text: string; onPress: () => void }> {
  const calls = mockAlert.mock.calls;
  return calls[calls.length - 1][2] as Array<{ text: string; onPress: () => void }>;
}

describe('open_link 确认弹窗', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetOpenLinkDialog();
    setOpenLinkEmitter(() => {});
  });

  it('工具秒回请求提示，不等待用户点击', async () => {
    const tool = createOpenLinkTool();
    expect(await tool.call({ url: 'https://example.com/a' })).toBe('tool.openLinkRequested');
    expect(mockAlert).toHaveBeenCalledTimes(1);
    // 没点按钮，Promise 也已 resolve（不阻塞 LLM）
  });

  it('同一轮连续调用两次：只弹一次框，第二次返回处理中', async () => {
    const tool = createOpenLinkTool();
    await tool.call({ url: 'https://example.com/a' });
    const second = await tool.call({ url: 'https://example.com/a' });
    expect(second).toBe('tool.openLinkInProgress');
    expect(mockAlert).toHaveBeenCalledTimes(1); // 关键：没有第二次弹框
  });

  it('点「打开」才 emit 链接；取消不 emit，且都能重新弹框', async () => {
    const emit = jest.fn();
    setOpenLinkEmitter(emit);
    const tool = createOpenLinkTool();

    await tool.call({ url: 'https://example.com/b' });
    expect(emit).not.toHaveBeenCalled(); // 没点之前不打开
    buttons()[1].onPress(); // 打开
    expect(emit).toHaveBeenCalledWith('https://example.com/b');

    await tool.call({ url: 'https://example.com/c' });
    expect(mockAlert).toHaveBeenCalledTimes(2);
    buttons()[0].onPress(); // 取消
    expect(emit).toHaveBeenCalledTimes(1); // 取消不新增
  });

  it('非法 URL 不弹框', async () => {
    const tool = createOpenLinkTool();
    expect(await tool.call({ url: 'not-a-url' })).toBe('tool.openLinkBadFormat');
    expect(mockAlert).not.toHaveBeenCalled();
  });
});
