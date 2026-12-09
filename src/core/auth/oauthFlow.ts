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
import { Alert, AppState, Linking } from 'react-native';
import { z } from 'zod';
import { callMcpToolDirect, findMcpTool, setMcpOAuthToken, setMcpOAuthTokenHeader, getMcpOAuthTokenState, oauthLog } from '../tools/mcpTool';
import { saveOAuthToken, saveOAuthTokenHeader } from './oauthToken';
import { t } from '../i18n';
import { APP_ENV } from '../../config';

/** 各环境独立的 OAuth 回调 scheme：三个 App 同机共存时回调不会串台 */
const SCHEME_BY_ENV: Record<string, string> = {
  dev: 'xiaoxiongapp-dev',
  test: 'xiaoxiongapp-test',
  pro: 'xiaoxiongapp',
};
export function getOAuthCallbackScheme(): string {
  return SCHEME_BY_ENV[APP_ENV] ?? 'xiaoxiongapp';
}
export function getOAuthCallbackUrl(): string {
  return `${getOAuthCallbackScheme()}://oauth/callback`;
}
// 工具名由动态发现获得（不写死具体工具名/前缀）

type PendingResolve = { resolve: (r: string) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };
let pending: PendingResolve | null = null;
/** 防重入：同一时刻只允许一个 OAuth 流程，避免 LLM 反复调工具导致多次授权/死循环 */
let oauthInFlight: Promise<string> | null = null;
/**
 * 弹框当次就置位（不是点「去授权」才置位）：LLM 超时后 withRetry 会重起一轮 agent，
 * 再次调授权工具；若不在这里拦，会连续弹好几次框。取消/授权结束都要清掉，允许下次重新弹。
 */
let oauthDialogShown = false;
/**
 * 授权冷却：用户去浏览器但没完成授权就返回（或取消）后，一段时间内不再自动弹框。
 * 否则没有 token → 数据工具一直报需要授权 → LLM 每轮都调 oauth_login → 反复弹框骚扰用户。
 */
const OAUTH_COOLDOWN_MS = 60_000;
let oauthCooldownUntil = 0;
/** 用户离开 App 去浏览器时置位：回到前台且无 code 回调说明没完成 */
let leftForBrowser = false;
function startOAuthCooldown(): void {
  oauthCooldownUntil = Date.now() + OAUTH_COOLDOWN_MS;
  leftForBrowser = false;
  oauthLog(`进入授权冷却 ${OAUTH_COOLDOWN_MS}ms`);
}
/** 重置弹框锁（测试用；真实场景由取消/授权结束清除） */
export function resetOAuthDialog(): void {
  oauthDialogShown = false;
  oauthInFlight = null;
  oauthCooldownUntil = 0;
  leftForBrowser = false;
}

/** 授权成功后回调（question + 发起轮的 turnId）：由 factory 注册，用于自动续问 */
type OAuthSuccessHandler = (question: string, turnId: number) => void;
let oauthSuccessHandler: OAuthSuccessHandler | null = null;
export function setOAuthSuccessHandler(cb: OAuthSuccessHandler | null): void { oauthSuccessHandler = cb; }

/**
 * 每轮 toolkit → 本轮问题/turnId 的 getter。toolkit 每轮新建，用 WeakMap 避免全局可变状态串味；
 * MCP 工具重注册（tools/list、list_changed、探活）时按 toolkit 取回，不会拿到旧问题。
 */
type TurnContext = { question: string; turnId: number };
const toolContext = new WeakMap<object, () => TurnContext>();
export function setMcpToolContext(toolkit: object, getContext: () => TurnContext): void {
  toolContext.set(toolkit, getContext);
}
export function getMcpToolContext(toolkit: object): TurnContext {
  return toolContext.get(toolkit)?.() ?? { question: '', turnId: -1 };
}

/** 工具立即返回的提示（行为约束由 skill 指引给出，这里只描述事实） */
function requestedMessage(): string {
  return t('oauth.requested');
}

/**
 * 是否为会弹确认框的授权工具（协议语义判定，非业务写死）：
 * 命中后客户端应停止 agent 后续生成——工具已秒回弹框，再生成一轮既慢又可能重复调工具。
 */
export function isOAuthAuthorizeTool(name: string | undefined): boolean {
  if (!name) return false;
  const n = name.toLowerCase();
  return n.includes('oauth') && n.includes('authorize');
}

/** App 启动时调用：监听 URL scheme 回调 */
export function initOAuthLinkListener(): () => void {
  const callbackUrl = getOAuthCallbackUrl();
  const sub = Linking.addEventListener('url', ({ url }) => {
    console.error('[Z3] url callback=', url.slice(0, 80), 'expect=', callbackUrl);
    if (!url.startsWith(callbackUrl)) return;
    const code = new URL(url).searchParams.get('code');
    const state = new URL(url).searchParams.get('state') ?? undefined;
    oauthLog(`回调 code=${!!code} pending=${!!pending}`);
    if (code && pending) {
      clearTimeout(pending.timer);
      const p = pending; pending = null;
      p.resolve(JSON.stringify({ code, state }));
    }
  });
  // 冷启动：App 被 URL 唤起时 initialURL 带回调
  void Linking.getInitialURL().then(url => {
    if (!url?.startsWith(callbackUrl)) return;
    const code = new URL(url).searchParams.get('code');
    const state = new URL(url).searchParams.get('state') ?? undefined;
    if (code && pending) {
      clearTimeout(pending.timer);
      const p = pending; pending = null;
      p.resolve(JSON.stringify({ code, state }));
    }
  }).catch(() => undefined);
  // 去浏览器授权后没完成就返回：回前台时没有 code 回调 → 进入冷却，避免反复弹框。
  // 用 timeout 等 Linking 回调先处理：成功回调会清 pending 并置 oauthInFlight=null。
  const appSub = AppState.addEventListener('change', state => {
    if (state === 'background' || state === 'inactive') {
      if (oauthInFlight) leftForBrowser = true;
      return;
    }
    if (state === 'active' && leftForBrowser && oauthInFlight) {
      setTimeout(() => {
        // 若还在等待回调（没拿到 code），说明用户没完成就回来了
        if (leftForBrowser && oauthInFlight && pending) startOAuthCooldown();
        leftForBrowser = false;
      }, 600);
    }
  });
  return () => { sub.remove(); appSub.remove(); };
}

/**
 * 通用授权入口：立即弹原生确认框，用户点「去授权」才走完整流程（fire-and-forget）。
 * 工具调用同步返回提示文本，不阻塞 LLM（避免 12s 超时）；授权成功后经 oauthSuccessHandler 自动续问。
 */
export function requestOAuthLogin(question: string, turnId: number): string {
  oauthLog(`弹框请求 q=${question.slice(0,8)} turn=${turnId} shown=${oauthDialogShown} inflight=${!!oauthInFlight} cooldown=${oauthCooldownUntil > Date.now()}`);
  // 冷却期：刚取消/未完成授权，不弹框，静默返回提示（LLM 会念给用户，但不骚扰）
  if (Date.now() < oauthCooldownUntil) {
    oauthLog('冷却期内，不弹框');
    return t('oauth.cooldown');
  }
  // 弹框当次就上锁：LLM 重试/重复调用时只返回提示，不再弹第二个框
  if (oauthDialogShown || oauthInFlight) {
    oauthLog('被锁拦住，不弹框');
    return t('oauth.inProgress');
  }
  oauthDialogShown = true;
  Alert.alert(
    t('oauth.confirmTitle'),
    t('oauth.confirmMessage'),
    [
      {
        text: t('oauth.cancel'),
        style: 'cancel',
        onPress: () => { oauthDialogShown = false; startOAuthCooldown(); }, // 取消后冷却，避免每句话都弹
      },
      {
        text: t('oauth.goAuthorize'),
        onPress: () => {
          if (oauthInFlight) return;
          oauthInFlight = doOAuthLogin(question, turnId)
            .catch(() => t('oauth.incomplete'))
            .finally(() => { oauthInFlight = null; oauthDialogShown = false; });
        },
      },
    ],
    { cancelable: true, onDismiss: () => { oauthDialogShown = false; } },
  );
  return requestedMessage();
}

/** 执行完整 OAuth 登录流程（保留旧入口；无 question/turnId 时不触发自动续问） */
export async function runOAuthLogin(): Promise<string> {
  if (oauthInFlight) return oauthInFlight;
  oauthInFlight = doOAuthLogin().finally(() => { oauthInFlight = null; });
  return oauthInFlight;
}

/**
 * MCP 工具返回 → 业务对象。
 * 服务端改为透传上游信封 {code, data:{...}, msg}：真数据在 data 里；
 * 同时兼容旧的「外层 content[0].text 包一层 JSON」与「直接对象」两种形状。
 */
function unwrapToolResult(raw: string): Record<string, unknown> {
  let outer: Record<string, unknown>;
  try { outer = JSON.parse(raw); } catch { return {}; }
  let body: Record<string, unknown> = outer;
  // MCP content[0].text 里再包一层 JSON
  const content = outer.content as Array<{ text?: string }> | undefined;
  const text = content?.[0]?.text;
  if (typeof text === 'string') {
    try { body = JSON.parse(text); } catch { /* 保持 outer */ }
  }
  // 上游信封：{code, data:{...}, msg} → 取 data；把外层 code/msg/error 带上供错误判定
  if (body.data && typeof body.data === 'object' && !Array.isArray(body.data)) {
    const data = body.data as Record<string, unknown>;
    return {
      ...data,
      code: data.code ?? body.code,
      msg: data.msg ?? body.msg,
      ...(body.error !== undefined ? { error: body.error } : {}),
    };
  }
  return body;
}

/** 信封错误判定：code 非 0 或带 error/msg 视为失败 */
function toolError(body: Record<string, unknown>): string | null {
  const code = body.code;
  if (typeof code === 'number' && code !== 0) {
    return String(body.msg ?? body.error ?? `code=${code}`);
  }
  if (typeof body.error === 'string' && body.error) return body.error;
  return null;
}

async function doOAuthLogin(question?: string, turnId?: number): Promise<string> {
      // 失败时弹提示：doOAuthLogin 是 fire-and-forget，返回值被吞，不主动弹用户永远看不到失败
      // 同时进冷却：失败后下一句话若又触发授权，不会立刻再弹框骚扰
      const fail = (msg: string): string => {
        startOAuthCooldown();
        Alert.alert(t('oauth.failedTitle'), msg);
        return msg;
      };
      // 0. 动态发现服务端 OAuth 工具名（不写死具体工具名/前缀）
      console.error('[Z6] doOAuthLogin start');
      const authorizeTool = await findMcpTool('oauth_authorize_url');
      const exchangeTool = await findMcpTool('oauth_exchange_code');
      console.error('[Z6] tools=', authorizeTool, exchangeTool);
      if (!authorizeTool || !exchangeTool) return fail(t('oauth.serviceUnavailable'));

      // 1. 拿授权地址（兼容信封 data / MCP content[0].text / 直接对象）
      // 传当前环境的 redirect_uri：服务端按它生成 authorizeUrl 并关联 state，
      // 换 token 时再传同一个，满足 OAuth authorize/token redirect_uri 一致性要求。
      const callbackUrl = getOAuthCallbackUrl();
      const raw = await callMcpToolDirect(authorizeTool, { redirect_uri: callbackUrl });
      const info = unwrapToolResult(raw);
      const authErr = toolError(info);
      if (authErr) {
        console.error('[OAUTH-FAIL] authorize_url 返回错误=', authErr, 'raw=', raw.slice(0, 200));
        return fail(t('oauth.getUrlFailed'));
      }
      const authorizeUrl = typeof info.authorizeUrl === 'string' ? info.authorizeUrl : '';
      oauthLog(`authorizeUrl=${!!authorizeUrl} keys=${Object.keys(info).join(',')}`);
      if (!authorizeUrl) return fail(t('oauth.getUrlFailed'));
      oauthLog(`env=${APP_ENV} callback=${callbackUrl}`);
      // token 请求头名由服务端授权工具返回，不写死在客户端
      const tokenHeaderRaw = info.tokenHeader ?? info.tokenName;
      const tokenHeader = typeof tokenHeaderRaw === 'string' && tokenHeaderRaw.trim() ? tokenHeaderRaw.trim() : null;
      oauthLog(`tokenHeader=${tokenHeader}`);

      // 2. 等待回调（在打开浏览器前注册 pending，避免回调丢失）
      const callback = new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => { pending = null; reject(new Error(t('oauth.timeout'))); }, 120000);
        pending = { resolve, reject, timer };
      });

      // 3. 打开浏览器
      console.error('[Z6] openURL=', authorizeUrl.slice(0, 80));
      try { await Linking.openURL(authorizeUrl); }
      catch (e) { console.error('[Z6] openURL FAILED=', String(e)); return fail(t('oauth.getUrlFailed')); }

      // 4. 等用户授权回调
      let code: string;
      try {
        const r = JSON.parse(await callback); code = r.code;
      } catch { return fail(t('oauth.incomplete')); }

      // 5. code 换 token（透传信封 → data.access_token）
      // 传 redirect_uri：需与生成授权地址时一致（服务端 schema 要求），
      // 三环境共存时各自用自己 scheme，换 token 不会串台。
      // state 仅用于回调本地校验，不参与换 token（schema 不接受 state）。
      const tokenRaw = await callMcpToolDirect(exchangeTool, { code, redirect_uri: callbackUrl });
      const tokenInfo = unwrapToolResult(tokenRaw);
      const exchErr = toolError(tokenInfo);
      if (exchErr) {
        console.error('[OAUTH-FAIL] 换token返回错误=', exchErr, 'raw=', tokenRaw.slice(0, 300));
        return fail(t('oauth.credentialFailed'));
      }
      const token = typeof tokenInfo.access_token === 'string' ? tokenInfo.access_token : '';
      console.error('[Z4] token ok=', !!token, 'len=', token.length, 'keys=', Object.keys(tokenInfo).join(','));
      oauthLog(`换token ok=${!!token} len=${token.length}`);
      if (!token) {
        console.error('[OAUTH-FAIL] 换token无access_token raw=', tokenRaw.slice(0, 300));
        return fail(t('oauth.credentialFailed'));
      }

      // 6. 存 token + header 名 + 注入 MCP
      await saveOAuthToken('askdata', token);
      setMcpOAuthToken(token);
      if (tokenHeader) {
        await saveOAuthTokenHeader('askdata', tokenHeader);
        setMcpOAuthTokenHeader(tokenHeader);
      }
      const tokenState = getMcpOAuthTokenState();
      oauthLog(`存完 回读 hasToken=${tokenState.hasToken} hdr=${tokenState.header} successHandler=${!!oauthSuccessHandler} turn=${turnId}`);
      oauthLog(`OK 回读 hasToken=${tokenState.hasToken} hdr=${tokenState.header}`);
      // 授权成功：通知上层自动续问（带 question + 发起轮 turnId）
      console.error('[Z5] success handler q=', question?.slice(0, 12), 'hasHandler=', !!oauthSuccessHandler);
      if (question && oauthSuccessHandler) oauthSuccessHandler(question, turnId ?? -1);
      // 授权成功：弹提示（doOAuthLogin 是 fire-and-forget，返回值被吞，不弹用户看不到）
      // 延后到续问发起之后再弹，避免弹框抢占影响续问状态
      setTimeout(() => Alert.alert(t('oauth.successTitle'), t('oauth.success')), 300);
  return t('oauth.success');
}

/**
 * 本地系统工具：oauth_login —— LLM 发现需要授权时调用。
 * getContext 由每轮 handler 传入（本轮问题 + turnId），避免全局可变状态串味。
 */
export function createOAuthLoginTool(getContext?: () => { question: string; turnId: number }) {
  return {
    name: 'oauth_login',
    description: t('tool.oauthLogin'),
    inputSchema: z.object({}),
    call: async (): Promise<string> => {
      const ctx = getContext?.();
      return requestOAuthLogin(ctx?.question ?? '', ctx?.turnId ?? -1);
    },
  };
}
