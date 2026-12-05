/**
 * 远程 MCP 工具接入（手写 JSON-RPC 客户端，不依赖 AgentScope MCP SDK）。
 *
 * 为什么手写：SDK 的 StreamableHTTP/SSE transport 依赖 Web Streams（response.body.pipeThrough
 * / ReadableStream），RN Hermes 的 fetch 不支持流式 body，polyfill 又会让 App 崩溃。
 * 但 MCP 协议本身只是 JSON-RPC over HTTP：RN 的 fetch 能拿到完整的 SSE 文本（await response.text()），
 * 解析 data: 行即可。所以用手写客户端实现协议，用 AgentScope Toolkit 注册工具给 Agent。
 *
 * 保留 app-product 的健壮性：超时、Session not found 自动重连、定时探活、指数退避、工具自愈。
 */
import type { Toolkit } from '@agentscope-ai/agentscope/tool';
import type { AppConfig } from '../../config';
import { getApiKey, config } from '../../config';
import { getLocale } from '../i18n';
import { getOAuthToken, getOAuthTokenHeader } from '../auth/oauthToken';
import { runOAuthLogin } from '../auth/oauthFlow';

type McpConfig = NonNullable<AppConfig['mcp']>;

const REQUEST_TIMEOUT_MS = 15000;
const PROBE_TIMEOUT_MS = 8000;
const DEFAULT_KEEPALIVE_MS = 30000;
const MAX_RETRY = 2;

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`MCP 超时：${label}`)), ms);
    p.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
}

/** 最近一次 MCP 状态（供 debug 面板） */
export const mcpDebug = { count: 0, clients: 0, lastError: '', registeredAt: 0, sessionId: '', cfg: '', phase: '' };

/** MCP 会话：session id + 请求方法。服务端空闲会关 session，Session not found 时重建。 */
class McpSession {
  private sessionId = '';
  private requestId = 0;
  constructor(private readonly cfg: McpConfig) {}

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      // 服务端要求同时声明两种类型，否则 406
      Accept: 'application/json, text/event-stream',
      ...(this.cfg.headers ?? {}),
    };
    const key = getApiKey(this.cfg.apiKey);
    if (key) h.Authorization = `Bearer ${key}`;
    // 用户级 token：请求头名由服务端授权工具返回（不写死），网关透传给上游
    if (oauthTokenCache && oauthTokenHeaderCache) h[oauthTokenHeaderCache] = `Bearer ${oauthTokenCache}`;
    if (this.sessionId) h['mcp-session-id'] = this.sessionId;
    return h;
  }

  /** 发一个 JSON-RPC 请求，返回 result（解析 SSE 的 data: 行）。 */
  private async rpc(method: string, params?: unknown, isNotification = false): Promise<unknown> {
    const id = isNotification ? undefined : ++this.requestId;
    const body: Record<string, unknown> = { jsonrpc: '2.0', method, ...(id !== undefined ? { id } : {}), ...(params ? { params } : {}) };
    const res = await withTimeout(
      fetch(this.cfg.url!, { method: 'POST', headers: this.headers(), body: JSON.stringify(body) }),
      REQUEST_TIMEOUT_MS, method,
    );
    // 服务端在 initialize 响应的 mcp-session-id 头里给 session id
    const sid = res.headers?.get?.('mcp-session-id');
    if (sid) { this.sessionId = sid; mcpDebug.sessionId = sid; }
    if (isNotification) return undefined; // notifications/initialized 返回 202 无 body
    if (!res.ok) throw new Error(`${method} HTTP ${res.status}`);
    const text = await res.text(); // RN fetch 一次性读完整 SSE 文本，不需要 ReadableStream
    // 解析 SSE：每行 "data: {...}"，取第一个 JSON-RPC 响应
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      try {
        const obj = JSON.parse(trimmed.slice(5).trim());
        if (obj.error) throw new Error(`${method}: ${obj.error.message ?? JSON.stringify(obj.error)}`);
        return obj.result;
      } catch (e) {
        if ((e as Error).message?.startsWith(method)) throw e;
        // 非法 data 行，跳过
      }
    }
    throw new Error(`${method}: 响应无 data（${text.slice(0, 80)}）`);
  }

  /** 握手：initialize + notifications/initialized。session 失效时重建。 */
  async handshake(): Promise<void> {
    await this.rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'xiaoxiong-rn', version: '1.0' },
    });
    await this.rpc('notifications/initialized', undefined, true);
  }

  /** 列出工具（MCP tools/list），返回 ToolSchema[]。 */
  async listTools(): Promise<Array<{ name: string; description?: string; inputSchema?: unknown }>> {
    const result = await this.rpc('tools/list', {}) as { tools?: Array<{ name: string; description?: string; inputSchema?: unknown }> };
    return result?.tools ?? [];
  }

  /** 调用工具（MCP tools/call），返回可读文本。 */
  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await this.rpc('tools/call', { name, arguments: args }) as {
      content?: Array<{ type?: string; text?: string }>; isError?: boolean;
    };
    const text = (result?.content ?? []).filter(c => c.type === 'text' || !c.type).map(c => c.text ?? '').join('\n');
    if (result?.isError) return `工具调用失败：${text || '未知错误'}`;
    return text || JSON.stringify(result ?? {});
  }

  invalidate(): void { this.sessionId = ''; }
}

/** 模块级单例：会话 + 探活定时器。 */
let session: McpSession | null = null;
let sessionTimer: ReturnType<typeof setTimeout> | null = null;
let probing = false;
let stopped = false;
let toolkitRef: Toolkit | null = null;
let configRef: McpConfig | null = null;
/** 用户 OAuth token 缓存（askdata）：授权后或 App 启动时载入，MCP 请求同步注入 */
let oauthTokenCache: string | null = null;
/** 用户 token 的请求头名：由服务端 oauth_authorize_url 返回，不写死在客户端 */
let oauthTokenHeaderCache: string | null = null;
/** 更新 MCP 请求携带的用户 token（授权成功后调用） */
export function setMcpOAuthToken(token: string | null): void { oauthTokenCache = token; }
/** 更新 token 请求头名（由服务端授权工具返回） */
export function setMcpOAuthTokenHeader(header: string | null): void { oauthTokenHeaderCache = header; }
/** App 启动时从 secure-store 恢复 token 及其 header 名 */
export async function restoreMcpOAuthToken(provider = 'askdata'): Promise<void> {
  oauthTokenCache = await getOAuthToken(provider);
  oauthTokenHeaderCache = await getOAuthTokenHeader(provider) ?? config.mcp?.oauthTokenHeader ?? null;
}

/** 直接调用一个已注册的远程 MCP 工具（供本地系统工具如 oauth_login 内部调用） */
export async function callMcpToolDirect(name: string, args: Record<string, unknown>): Promise<string> {
  if (!session) throw new Error('MCP 未初始化');
  return session.callTool(name, args);
}

/** 按用途动态发现 MCP 工具名（不写死具体工具名/前缀） */
export async function findMcpTool(purpose: 'oauth_authorize_url' | 'oauth_exchange_code'): Promise<string | null> {
  if (!session) return null;
  const tools = await session.listTools();
  return tools.find(t => t.name.includes(purpose))?.name ?? null;
}

/** 统计 toolkit 里 MCP 工具数（name 带 __ 前缀）。 */
export function mcpToolCount(toolkit: Toolkit): number {
  const schemas = toolkit.getJSONSchemas() as Array<{ function?: { name?: string } }>;
  return schemas.reduce((n, s) => n + ((s.function?.name ?? '').includes('__') ? 1 : 0), 0);
}

/** 增强天气工具描述：引导 LLM 先调 get_current_location 拿经纬度再传必填参数。 */
function enhanceWeatherDescription(toolkit: Toolkit): void {
  const tools = (toolkit as unknown as { tools: Array<{ name?: string; description?: string }> }).tools ?? [];
  const add = getLocale().startsWith('en')
    ? '\n\n[CALL FIRST] For weather questions, first call get_current_location to obtain latitude/longitude, then pass them as the required latitude/longitude arguments. Never fabricate weather data.'
    : '\n\n【调用前置】用户问天气时先调用 get_current_location 拿到经纬度，把 latitude、longitude 传进来（必填）；不要自己编造天气数据。';
  for (const t of tools) {
    if ((t.name ?? '').includes('weather') && t.description && !t.description.includes('调用前置') && !t.description.includes('CALL FIRST')) {
      t.description += add;
    }
  }
}

/** 注册 MCP 工具到 Toolkit：tools/list → 包装成 AgentScope Tool。 */
async function registerTools(toolkit: Toolkit, cfg: McpConfig): Promise<void> {
  if (!session) session = new McpSession(cfg);
  mcpDebug.phase = 'handshake';
  await session.handshake();
  mcpDebug.phase = 'listTools';
  const tools = await session.listTools();
  mcpDebug.phase = `got${tools.length}`;
  for (const t of tools) {
    // 按 cfg.only 过滤（可选）
    if (cfg.only && cfg.only.length && !cfg.only.some(o => t.name.includes(o))) continue;
    const tool = {
      name: t.name,
      description: t.description ?? '',
      inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
      call: async (args: Record<string, unknown>): Promise<string> => {
        // skill 驱动：LLM 按 skill 指引调 oauth_authorize_url 时，客户端拦截走完整授权流程
        // （服务端工具只返回 URL，LLM 无法自己打开浏览器）。
        if (t.name.includes('oauth_authorize_url')) {
          return runOAuthLogin();
        }
        try {
          return await session!.callTool(t.name, args);
        } catch (e) {
          // Session not found / 连接失效：重建 session 后重试一次
          if ((e as Error).message?.includes('Session not found')) {
            session!.invalidate();
            await session!.handshake();
            return await session!.callTool(t.name, args);
          }
          throw e;
        }
      },
    };
    (toolkit as unknown as { registerToolFunction(t: unknown): void }).registerToolFunction(tool);
  }
  enhanceWeatherDescription(toolkit);
  mcpDebug.count = mcpToolCount(toolkit);
  mcpDebug.clients = session ? 1 : 0;
  mcpDebug.lastError = '';
  mcpDebug.registeredAt = Date.now();
}

/** 定时探活：ping/listTools，失败或 Session not found 就重建 session 并重注册工具。 */
function scheduleSessionCheck(toolkit: Toolkit, cfg: McpConfig): void {
  if (sessionTimer) clearTimeout(sessionTimer);
  const base = cfg.keepAliveMs && cfg.keepAliveMs >= 5000 ? cfg.keepAliveMs : DEFAULT_KEEPALIVE_MS;
  let consecutiveFail = 0;
  const schedule = (delay: number) => {
    if (stopped) return;
    sessionTimer = setTimeout(async () => {
      if (probing) { schedule(delay); return; }
      probing = true;
      let failed = false;
      try {
        if (!session) throw new Error('no session');
        await withTimeout(session.listTools(), PROBE_TIMEOUT_MS, '探活');
      } catch (e) {
        failed = true;
        // 重建 session 与工具
        try {
          // 清掉旧的 MCP 工具
          const tk = toolkit as unknown as { tools: Array<{ name?: string; type?: string }> };
          tk.tools = tk.tools.filter(t => !(t.type === 'mcp' && (t.name ?? '').includes('__')));
          session = new McpSession(cfg);
          await registerTools(toolkit, cfg);
        } catch { /* 下次再试 */ }
      } finally {
        probing = false;
      }
      consecutiveFail = failed ? Math.min(consecutiveFail + 1, 6) : 0;
      schedule(Math.min(base * 2 ** consecutiveFail, 300000));
    }, delay);
  };
  schedule(base);
}

/** 初始化远程 MCP（幂等，供 RnAiHandler 每次创建 Agent 时调用）。 */
export async function initRemoteMcp(toolkit: Toolkit, cfg: McpConfig | undefined): Promise<void> {
  stopped = false;
  mcpDebug.cfg = cfg ? `${cfg.enabled ? 'on' : 'off'}:${cfg.url ? 'url' : 'nourl'}` : 'none';
  if (!cfg?.enabled || !cfg.url) return;
  if (toolkitRef === toolkit && configRef === cfg && session && mcpToolCount(toolkit) > 0) {
    if (!sessionTimer) scheduleSessionCheck(toolkit, cfg);
    return;
  }
  if (sessionTimer) { clearTimeout(sessionTimer); sessionTimer = null; }
  toolkitRef = toolkit;
  configRef = cfg;
  session = new McpSession(cfg);
  for (let attempt = 0; attempt <= MAX_RETRY; attempt++) {
    try {
      await registerTools(toolkit, cfg);
      scheduleSessionCheck(toolkit, cfg);
      return;
    } catch (e) {
      mcpDebug.lastError = (e as Error).message?.slice(0, 100) ?? String(e);
      mcpDebug.count = 0;
      session = null;
      if (attempt < MAX_RETRY) await new Promise<void>(r => setTimeout(r, 500 * (attempt + 1)));
    }
  }
}

/** App 退出时停止探活。 */
export function stopRemoteMcp(): void {
  stopped = true;
  if (sessionTimer) { clearTimeout(sessionTimer); sessionTimer = null; }
  session = null;
  toolkitRef = null;
  configRef = null;
}
