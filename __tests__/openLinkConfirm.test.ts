/**
 * 复测 open_link 确认弹窗次数：
 * LLM 重试 / 下一轮重复调用时，确认框只弹一次（工具层防重入兜底）。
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

describe('open_link 确认弹窗次数', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetOpenLinkDialog();
    setOpenLinkEmitter(() => {});
  });

  it('同一轮连续调用两次：只弹一次框，第二次返回处理中', async () => {
    const tool = createOpenLinkTool();
    const first = tool.call({ url: 'https://example.com/a' });
    expect(mockAlert).toHaveBeenCalledTimes(1);

    const second = await tool.call({ url: 'https://example.com/a' });
    expect(second).toBe('tool.openLinkInProgress');
    expect(mockAlert).toHaveBeenCalledTimes(1); // 关键：没有第二次弹框

    buttons()[1].onPress(); // 同意
    expect(await first).toBe('tool.openLinkOpened');
  });

  it('点同意后锁清除，下一次可重新弹框，且链接正确 emit', async () => {
    const emit = jest.fn();
    setOpenLinkEmitter(emit);
    const tool = createOpenLinkTool();

    const p = tool.call({ url: 'https://example.com/b' });
    buttons()[1].onPress();
    expect(await p).toBe('tool.openLinkOpened');
    expect(emit).toHaveBeenCalledWith('https://example.com/b');

    tool.call({ url: 'https://example.com/c' });
    expect(mockAlert).toHaveBeenCalledTimes(2);
    buttons()[0].onPress(); // 取消
    await Promise.resolve();
  });

  it('点取消后锁清除，可重新弹框', async () => {
    const tool = createOpenLinkTool();

    const p = tool.call({ url: 'https://example.com/d' });
    buttons()[0].onPress();
    expect(await p).toBe('tool.openLinkCancel');

    tool.call({ url: 'https://example.com/e' });
    expect(mockAlert).toHaveBeenCalledTimes(2);
    buttons()[0].onPress();
    await Promise.resolve();
  });

  it('非法 URL 不弹框', async () => {
    const tool = createOpenLinkTool();
    expect(await tool.call({ url: 'not-a-url' })).toBe('tool.openLinkBadFormat');
    expect(mockAlert).not.toHaveBeenCalled();
  });
});
