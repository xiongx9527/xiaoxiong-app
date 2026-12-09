/**
 * OAuth 确认框 + 不阻塞 LLM：
 * - 工具调用同步返回提示，不打开浏览器、不等待回调（避免 12s LLM 超时）
 * - 只有用户点「去授权」才跳转；成功后回调 question/turnId 供自动续问
 */
const mockAlert = jest.fn((..._args: unknown[]) => undefined);
const mockOpenUrl = jest.fn(async (_url: string) => undefined);
const mockAddEventListener = jest.fn(
  (_event: string, _handler: (e: { url: string }) => void) => ({ remove: jest.fn() }),
);
const mockGetInitialURL = jest.fn(async () => null);

jest.mock('react-native', () => ({
  Alert: { alert: (...args: unknown[]) => mockAlert(...args) },
  AppState: { addEventListener: () => ({ remove: jest.fn() }) },
  Linking: {
    addEventListener: (...args: unknown[]) => mockAddEventListener(args[0] as string, args[1] as (mockEv: { url: string }) => void),
    getInitialURL: () => mockGetInitialURL(),
    openURL: (url: string) => mockOpenUrl(url),
  },
}));

jest.mock('../src/config', () => ({ APP_ENV: 'dev' }));
jest.mock('../src/core/i18n', () => ({
  t: (key: string) => key,
  getLocale: () => 'zh',
}));

// 切换 MCP 工具返回格式：'envelope' = 新（{code:0,data:{...},msg:null}），'legacy' = 旧（content[0].text 包 JSON）
let mockToolFormat: 'envelope' | 'legacy' = 'envelope';
function wrapResult(data: Record<string, unknown>): string {
  if (mockToolFormat === 'envelope') return JSON.stringify({ code: 0, data, msg: null });
  return JSON.stringify({ content: [{ text: JSON.stringify(data) }] });
}
const mockCallDirect = jest.fn(async (name: string, _args?: Record<string, unknown>) => {
  if (name.includes('authorize')) {
    return wrapResult({ authorizeUrl: 'https://auth.test/login', tokenHeader: 'X-TOKEN' });
  }
  return wrapResult({ access_token: 'tok-123', expires_in: 7200 });
});
const mockFindTool = jest.fn(async (purpose: string) => `tool_${purpose}`);
const mockSaveToken = jest.fn(async (_provider: string, _token: string) => undefined);
const mockSaveHeader = jest.fn(async (_provider: string, _header: string) => undefined);
const mockSetToken = jest.fn((_token: string | null) => undefined);
const mockSetHeader = jest.fn((_header: string | null) => undefined);

jest.mock('../src/core/tools/mcpTool', () => ({
  callMcpToolDirect: (name: string, args: Record<string, unknown>) => mockCallDirect(name, args),
  findMcpTool: (purpose: string) => mockFindTool(purpose),
  setMcpOAuthToken: (token: string | null) => mockSetToken(token),
  setMcpOAuthTokenHeader: (header: string | null) => mockSetHeader(header),
  getMcpOAuthTokenState: () => ({ hasToken: true, header: 'X-SQLBOT-TOKEN' }),
  oauthLog: () => undefined,
}));
jest.mock('../src/core/auth/oauthToken', () => ({
  saveOAuthToken: (provider: string, token: string) => mockSaveToken(provider, token),
  saveOAuthTokenHeader: (provider: string, header: string) => mockSaveHeader(provider, header),
}));

import {
  initOAuthLinkListener,
  resetOAuthDialog,
  requestOAuthLogin,
  setOAuthSuccessHandler,
  setMcpToolContext,
  getMcpToolContext,
  createOAuthLoginTool,
} from '../src/core/auth/oauthFlow';

function flush(): Promise<void> { return new Promise(r => setTimeout(r, 0)); }
function buttons(): Array<{ text: string; onPress: () => void }> {
  const calls = mockAlert.mock.calls;
  return calls[calls.length - 1][2] as Array<{ text: string; onPress: () => void }>;
}

describe('requestOAuthLogin', () => {
  let removeListener: () => void;
  beforeEach(() => {
    jest.clearAllMocks();
    resetOAuthDialog();
    mockToolFormat = 'envelope';
    setOAuthSuccessHandler(null);
    removeListener = initOAuthLinkListener();
  });
  afterEach(() => removeListener());

  it('同步返回提示，不自动打开浏览器', () => {
    const ret = requestOAuthLogin('查天气', 5);
    expect(ret).toBe('oauth.requested');
    expect(mockAlert).toHaveBeenCalledTimes(1);
    expect(mockOpenUrl).not.toHaveBeenCalled();
  });

  it('点「取消」不打开浏览器、不回调', async () => {
    const handler = jest.fn();
    setOAuthSuccessHandler(handler);
    requestOAuthLogin('查天气', 5);
    buttons()[0].onPress(); // 取消
    await flush();
    expect(mockOpenUrl).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it('取消后进入冷却：紧接着再问不再弹框', () => {
    requestOAuthLogin('查天气', 5);
    buttons()[0].onPress(); // 取消 → 冷却 60s
    expect(mockAlert).toHaveBeenCalledTimes(1);
    // 冷却期内下一句话：返回冷却提示，不弹框
    expect(requestOAuthLogin('今天几号', 6)).toBe('oauth.cooldown');
    expect(mockAlert).toHaveBeenCalledTimes(1);
  });

  it('点「去授权」才打开浏览器，进行中不重复弹框，成功后回调 question+turnId', async () => {
    const handler = jest.fn();
    setOAuthSuccessHandler(handler);
    requestOAuthLogin('查天气', 5);
    buttons()[1].onPress(); // 去授权
    await flush(); await flush();
    expect(mockOpenUrl).toHaveBeenCalledWith('https://auth.test/login');
    expect(handler).not.toHaveBeenCalled(); // 还没收到回调

    // 进行中重复调用：返回进行中提示，不重复弹框
    expect(requestOAuthLogin('查天气', 5)).toBe('oauth.inProgress');
    expect(mockAlert).toHaveBeenCalledTimes(1);

    // 模拟浏览器回调（addEventListener 捕获的 handler）
    const urlHandler = mockAddEventListener.mock.calls[0][1];
    urlHandler({ url: 'xiaoxiongapp-dev://oauth/callback?code=abc&state=xyz' });
    await flush(); await flush(); await flush();
    expect(mockSaveToken).toHaveBeenCalledWith('askdata', 'tok-123');
    expect(handler).toHaveBeenCalledWith('查天气', 5);
    // 规范方案：授权地址生成与换 token 都传当前环境的 redirect_uri（OAuth 一致性）
    const authCall = mockCallDirect.mock.calls.find(c => String(c[0]).includes('authorize'));
    const exchCall = mockCallDirect.mock.calls.find(c => String(c[0]).includes('exchange'));
    expect(authCall?.[1]).toEqual({ redirect_uri: 'xiaoxiongapp-dev://oauth/callback' });
    expect(exchCall?.[1]).toEqual({ code: 'abc', redirect_uri: 'xiaoxiongapp-dev://oauth/callback' });
  });

  it('兼容旧格式 content[0].text：也能从顶层 access_token 取到 token', async () => {
    mockToolFormat = 'legacy';
    const handler = jest.fn();
    setOAuthSuccessHandler(handler);
    requestOAuthLogin('查天气', 5);
    buttons()[1].onPress();
    await flush(); await flush();
    const urlHandler = mockAddEventListener.mock.calls[0][1];
    urlHandler({ url: 'xiaoxiongapp-dev://oauth/callback?code=abc&state=xyz' });
    await flush(); await flush(); await flush();
    expect(mockSaveToken).toHaveBeenCalledWith('askdata', 'tok-123');
    expect(handler).toHaveBeenCalledWith('查天气', 5);
  });

  it('信封 code 非 0 或 error 时判失败，不存 token', async () => {
    mockCallDirect.mockImplementationOnce(async (name: string) => wrapResult({ authorizeUrl: 'https://auth.test/login', tokenHeader: 'X-TOKEN' }));
    mockCallDirect.mockImplementationOnce(async () => JSON.stringify({ code: 400, data: { error: 'invalid_grant' }, msg: 'invalid_grant' }));
    const handler = jest.fn();
    setOAuthSuccessHandler(handler);
    requestOAuthLogin('查天气', 5);
    buttons()[1].onPress();
    await flush(); await flush();
    const urlHandler = mockAddEventListener.mock.calls[0][1];
    urlHandler({ url: 'xiaoxiongapp-dev://oauth/callback?code=abc&state=xyz' });
    await flush(); await flush(); await flush();
    expect(mockSaveToken).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('turn context 传递', () => {
  beforeEach(() => { jest.clearAllMocks(); resetOAuthDialog(); });

  it('toolkit 绑定的 question/turnId 可被 MCP 拦截取回', () => {
    const tk = {};
    setMcpToolContext(tk, () => ({ question: '问数', turnId: 9 }));
    expect(getMcpToolContext(tk)).toEqual({ question: '问数', turnId: 9 });
    expect(getMcpToolContext({})).toEqual({ question: '', turnId: -1 });
  });

  it('本地 oauth_login 工具从 getContext 取问题，秒回不阻塞', async () => {
    const tool = createOAuthLoginTool(() => ({ question: '问数', turnId: 7 }));
    const ret = await tool.call();
    expect(ret).toBe('oauth.requested');
    expect(mockAlert).toHaveBeenCalledTimes(1);
  });
});
