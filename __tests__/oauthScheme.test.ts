/**
 * OAuth redirect_uri 按环境隔离（规范方案）：
 * 各环境用独立 scheme，三 App 同机共存回调不串台。
 * 完整授权/换 token 传参流程见 oauthConfirm.test.ts（已验证两边都传 redirect_uri）。
 */
jest.mock('../src/config', () => ({ APP_ENV: 'dev' }));
jest.mock('react-native', () => ({
  Alert: { alert: jest.fn() },
  Linking: {
    addEventListener: jest.fn(() => ({ remove: jest.fn() })),
    getInitialURL: jest.fn(async () => null),
    openURL: jest.fn(),
  },
}));
jest.mock('../src/core/i18n', () => ({ t: (k: string) => k }));
jest.mock('../src/core/tools/mcpTool', () => ({
  callMcpToolDirect: jest.fn(),
  findMcpTool: jest.fn(),
  setMcpOAuthToken: jest.fn(),
  setMcpOAuthTokenHeader: jest.fn(),
  getMcpOAuthTokenState: jest.fn(),
  oauthLog: jest.fn(),
}));
jest.mock('../src/core/auth/oauthToken', () => ({ saveOAuthToken: jest.fn(), saveOAuthTokenHeader: jest.fn() }));

import { getOAuthCallbackScheme, getOAuthCallbackUrl } from '../src/core/auth/oauthFlow';

describe('OAuth redirect_uri 按环境隔离', () => {
  it('dev 环境用独立 scheme', () => {
    expect(getOAuthCallbackScheme()).toBe('xiaoxiongapp-dev');
    expect(getOAuthCallbackUrl()).toBe('xiaoxiongapp-dev://oauth/callback');
  });

  it('回调地址格式正确', () => {
    expect(getOAuthCallbackUrl()).toMatch(/^xiaoxiongapp-dev:\/\/oauth\/callback$/);
  });
});
