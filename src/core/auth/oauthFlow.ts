/**
 * OAuth 授权流程（客户端侧）：
 * 服务端工具已生成完整授权 URL + 处理 PKCE/换 token，客户端只做浏览器跳转 + 回调中转 + token 存储。
 *
 * 流程：
 * 1. 调 MCP 工具 oauth_authorize_url 拿 authorizeUrl + state
 * 2. Linking.openURL 打开系统浏览器
 * 3. 用户授权后浏览器跳回 xiaoxiongapp://oauth/callback?code=xxx&state=xxx
 * 4. App 层收到 URL 调 handleOAuthCallback(code, state)
 * 5. 调 MCP 工具 oauth_exchange_code 换 token → 存 secure-store → 注入 MCP 请求
 */
import { Linking } from 'react-native';
import { z } from 'zod';
import { callMcpToolDirect, findMcpTool, setMcpOAuthToken, setMcpOAuthTokenHeader } from '../tools/mcpTool';
import { saveOAuthToken, saveOAuthTokenHeader } from './oauthToken';
import { t } from '../i18n';

export const OAUTH_CALLBACK_SCHEME = 'xiaoxiongapp://oauth/callback';
// 工具名由动态发现获得（不写死具体工具名/前缀）

type PendingResolve = { resolve: (r: string) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };
let pending: PendingResolve | null = null;
/** 防重入：同一时刻只允许一个 OAuth 流程，避免 LLM 反复调工具导致多次授权/死循环 */
let oauthInFlight: Promise<string> | null = null;

/** App 启动时调用：监听 URL scheme 回调 */
export function initOAuthLinkListener(): () => void {
  const sub = Linking.addEventListener('url', ({ url }) => {
    if (!url.startsWith('xiaoxiongapp://oauth/callback')) return;
    const code = new URL(url).searchParams.get('code');
    const state = new URL(url).searchParams.get('state') ?? undefined;
    if (code && pending) {
      clearTimeout(pending.timer);
      const p = pending; pending = null;
      p.resolve(JSON.stringify({ code, state }));
    }
  });
  // 冷启动：App 被 URL 唤起时 initialURL 带回调
  void Linking.getInitialURL().then(url => {
    if (!url?.startsWith('xiaoxiongapp://oauth/callback')) return;
    const code = new URL(url).searchParams.get('code');
    const state = new URL(url).searchParams.get('state') ?? undefined;
    if (code && pending) {
      clearTimeout(pending.timer);
      const p = pending; pending = null;
      p.resolve(JSON.stringify({ code, state }));
    }
  }).catch(() => undefined);
  return () => sub.remove();
}

/** 执行完整 OAuth 登录流程（供本地工具与 MCP 工具拦截共用） */
export async function runOAuthLogin(): Promise<string> {
  // 防重入：已有流程在跑就直接复用，避免多次打开浏览器/死循环
  if (oauthInFlight) return oauthInFlight;
  oauthInFlight = doOAuthLogin().finally(() => { oauthInFlight = null; });
  return oauthInFlight;
}

async function doOAuthLogin(): Promise<string> {
      // 0. 动态发现服务端 OAuth 工具名（不写死具体工具名/前缀）
      const authorizeTool = await findMcpTool('oauth_authorize_url');
      const exchangeTool = await findMcpTool('oauth_exchange_code');
      if (!authorizeTool || !exchangeTool) return t('oauth.serviceUnavailable');

      // 1. 拿授权地址（服务端返回 MCP content[0].text，是 JSON 字符串，需解析两层）
      const raw = await callMcpToolDirect(authorizeTool, {});
      let info: Record<string, unknown> = {};
      try {
        const outer = JSON.parse(raw);
        info = outer.content?.[0]?.text ? JSON.parse(outer.content[0].text) : outer;
      } catch { return t('oauth.getUrlFailed'); }
      const authorizeUrl = typeof info.authorizeUrl === 'string' ? info.authorizeUrl : '';
      if (!authorizeUrl) return t('oauth.getUrlFailed');
      // token 请求头名由服务端提供（如 X-SQLBOT-TOKEN），不写死在客户端
      const tokenHeader = typeof info.tokenHeader === 'string' && info.tokenHeader.trim() ? info.tokenHeader.trim() : null;

      // 2. 等待回调（在打开浏览器前注册 pending，避免回调丢失）
      const callback = new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => { pending = null; reject(new Error(t('oauth.timeout'))); }, 120000);
        pending = { resolve, reject, timer };
      });

      // 3. 打开浏览器
      await Linking.openURL(authorizeUrl);

      // 4. 等用户授权回调
      let code: string; let state: string | undefined;
      try {
        const r = JSON.parse(await callback); code = r.code; state = r.state;
      } catch { return t('oauth.incomplete'); }

      // 5. code 换 token
      const tokenRaw = await callMcpToolDirect(exchangeTool, { code, state });
      let tokenInfo: Record<string, unknown> = {};
      try {
        const outer = JSON.parse(tokenRaw);
        tokenInfo = outer.content?.[0]?.text ? JSON.parse(outer.content[0].text) : outer;
      } catch { return t('oauth.credentialFailed'); }
      const token = typeof tokenInfo.access_token === 'string' ? tokenInfo.access_token : '';
      if (!token) return t('oauth.credentialFailed');

      // 6. 存 token + header 名 + 注入 MCP
      await saveOAuthToken('askdata', token);
      setMcpOAuthToken(token);
      if (tokenHeader) {
        await saveOAuthTokenHeader('askdata', tokenHeader);
        setMcpOAuthTokenHeader(tokenHeader);
      }
  return t('oauth.success');
}

/** 本地系统工具：oauth_login —— LLM 发现需要授权时调用 */
export function createOAuthLoginTool() {
  return {
    name: 'oauth_login',
    description: t('tool.oauthLogin'),
    inputSchema: z.object({}),
    call: async (): Promise<string> => runOAuthLogin(),
  };
}
