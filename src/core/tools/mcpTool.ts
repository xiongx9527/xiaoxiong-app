/**
 * 远程 MCP 工具接入：使用官方 @modelcontextprotocol/sdk 的 Client（正宗 MCP 客户端）。
 *
 * 协议层（initialize 握手、协议版本协商、请求 id 匹配、超时、通知分发、tools/list、
 * tools/call、list_changed 处理）全部由官方 Client 负责；只把 transport 换成 RN 版
 * （mcpTransport.ts，fetch + 文本解析 SSE），绕开 RN Hermes 不支持的 ReadableStream。
 *
 * 业务层保留 app-product 的健壮性：超时、Session not found 自动重连、定时探活、
 * 指数退避、工具自愈、工具列表缓存。
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { jsonSchemaValidator, JsonSchemaType, JsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/types.js';
import type { Toolkit } from '@agentscope-ai/agentscope/tool';
import type { AppConfig } from '../../config';
import { getApiKey, config } from '../../config';
// 别名避免与工具列表循环变量 t 遮蔽
import { t as i18nT } from '../i18n';
import { getOAuthToken, getOAuthTokenHeader } from '../auth/oauthToken';
import { requestOAuthLogin, getMcpToolContext } from '../auth/oauthFlow';
import { RnMcpTransport } from './mcpTransport';
import { getMcpUrlOverride } from '../mcpConfig';

type McpConfig = NonNullable<AppConfig['mcp']>;

const REQUEST_TIMEOUT_MS = 15000;
const PROBE_TIMEOUT_MS = 8000;
const DEFAULT_KEEPALIVE_MS = 30000;
const MAX_RETRY = 2;

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`MCP timeout: ${label}`)), ms);
    p.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
}

/**
 * 透传校验器：不校验工具输出。
 * SDK 默认用 Ajv，Ajv 靠 new Function 动态编译 schema，Hermes 默认禁用 eval 会抛错。
 * 服务端工具的 outputSchema 我们也不需要强校验，直接放行。
 */
const passthroughValidator: jsonSchemaValidator = {
  getValidator<T>(_schema: JsonSchemaType): JsonSchemaValidator<T> {
    return (input: unknown): { valid: true; data: T; errorMessage: undefined } =>
      ({ valid: true, data: input as T, errorMessage: undefined });
  },
};

/** 最近一次 MCP 状态（供 debug 面板） */
export const mcpDebug = {
  count: 0,          // 已注册的 MCP 工具数
  resources: 0,      // resources/list 返回的 skill 资源数
  clients: 0,        // 当前连接数（0/1）
  lastError: '',
  registeredAt: 0,
  sessionId: '',
  cfg: '',
  phase: '',         // handshake / listTools / gotN / cachedN / notifyN / skillsChanged
};

/** tools/list 返回的工具定义 */
type ToolSchema = { name: string; description?: string; inputSchema?: unknown };

/** resources/list 返回的资源（skill 以 skill://<name> 暴露，mimeType=text/markdown） */
export type McpResource = { uri: string; name?: string; description?: string; mimeType?: string };

/** skill 清单变化订阅：remoteSkill 注册，收到 resources/list_changed 时清缓存 */
const resourcesChangedHandlers: Array<() => void> = [];
export function onMcpResourcesChanged(cb: () => void): void {
  resourcesChangedHandlers.push(cb);
}
function emitResourcesChanged(): void {
  for (const cb of resourcesChangedHandlers) {
    try { cb(); } catch { /* 单个订阅者异常不影响其他 */ }
  }
}

/**
 * 判断是否为 session 失效（需要重建连接）。
 * 服务端可能以 JSON-RPC error（Session not found / expired / invalid）或 HTTP 404 表达；
 * 404 且请求带 session 时基本都是 session 过期，值得重连一次。
 */
function isSessionError(err: unknown): boolean {
  const msg = String((err as { message?: string })?.message ?? err);
  if (/MCP HTTP 404/.test(msg)) return true;
  return /session/i.test(msg) && /(not\s*found|expired|invalid|terminated|closed|gone)/i.test(msg);
}

/** MCP 会话：官方 Client + RN transport。session 失效时重建。 */
class McpSession {
  private client: Client | null = null;
  private transport: RnMcpTransport | null = null;
  private connecting: Promise<void> | null = null;
  /**
   * @param cfg MCP 配置
   * @param onToolsChanged 服务端推 notifications/tools/list_changed 时回调（SDK 已自动重新 list）
   */
  constructor(
    private readonly cfg: McpConfig,
    private readonly onToolsChanged?: (tools: ToolSchema[]) => void,
  ) {}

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
    if (oauthTokenCache && oauthTokenHeaderCache) {
      h[oauthTokenHeaderCache] = `Bearer ${oauthTokenCache}`;
      oauthDebug.tokenState = `带token:${oauthTokenHeaderCache}:${oauthTokenCache.slice(0, 6)}`;
    } else {
      oauthDebug.tokenState = `无token cache=${!!oauthTokenCache} hdr=${oauthTokenHeaderCache}`;
      // 状态写入 oauthDebug.tokenState，不刷 ERR 红字
    }
    return h;
  }

  /** 连接 + 官方 initialize 握手（幂等；并发调用共用同一次连接） */
  async handshake(): Promise<void> {
    if (this.client) return;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      const transport = new RnMcpTransport(this.cfg.url!, () => this.headers());
      const client = new Client(
        { name: 'xiaoxiong-rn', version: '1.0' },
        {
          capabilities: {},
          jsonSchemaValidator: passthroughValidator,
          // 服务端推 notifications/tools/list_changed 时：SDK 自动重新 list，这里拿到新列表后
          // 刷新缓存并把新工具注册到当前 toolkit（工具增删即时生效，不等下一轮对话）
          listChanged: {
            tools: {
              debounceMs: 300,
              onChanged: (error, tools) => {
                if (error) {
                  mcpDebug.lastError = i18nT('debug.mcpListChanged', { msg: error.message.slice(0, 80) });
                  return;
                }
                if (!tools) return;
                const list = tools as ToolSchema[];
                cachedTools = { tools: list, at: Date.now() };
                mcpDebug.phase = `notify${list.length}`;
                this.onToolsChanged?.(list);
              },
            },
            // skill 以 MCP resource 暴露（skill://<name>）：清单变化时通知 skill 层清缓存重拉
            resources: {
              debounceMs: 300,
              onChanged: (error, resources) => {
                if (error) {
                  mcpDebug.lastError = i18nT('debug.mcpResourcesChanged', { msg: error.message.slice(0, 80) });
                  return;
                }
                if (resources) mcpDebug.resources = resources.length;
                mcpDebug.phase = 'skillsChanged';
                emitResourcesChanged();
              },
            },
          },
        },
      );
      await client.connect(transport);
      this.transport = transport;
      this.client = client;
      mcpDebug.sessionId = transport.sessionId ?? '';
    })();
    try {
      await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  /** 列出工具（官方 tools/list，含分页游标自动处理） */
  async listTools(): Promise<Array<{ name: string; description?: string; inputSchema?: unknown }>> {
    await this.handshake();
    const tools: Array<{ name: string; description?: string; inputSchema?: unknown }> = [];
    let cursor: string | undefined;
    do {
      const res = await this.client!.listTools(
        cursor ? { cursor } : undefined,
        { timeout: REQUEST_TIMEOUT_MS },
      );
      tools.push(...(res.tools as Array<{ name: string; description?: string; inputSchema?: unknown }>));
      cursor = res.nextCursor;
    } while (cursor);
    return tools;
  }

  /** 列出资源（官方 resources/list，含分页）。skill 以 skill://<name> 形式暴露。 */
  async listResources(): Promise<McpResource[]> {
    await this.handshake();
    const out: McpResource[] = [];
    let cursor: string | undefined;
    do {
      const res = await this.client!.listResources(
        cursor ? { cursor } : undefined,
        { timeout: REQUEST_TIMEOUT_MS },
      );
      out.push(...(res.resources as McpResource[]));
      cursor = res.nextCursor;
    } while (cursor);
    mcpDebug.resources = out.length;
    return out;
  }

  /** 读取资源正文（官方 resources/read），拼接所有 text 内容。 */
  async readResource(uri: string): Promise<string> {
    await this.handshake();
    const res = await this.client!.readResource({ uri }, { timeout: REQUEST_TIMEOUT_MS });
    const parts = (res.contents ?? []).map(c => ('text' in c && typeof c.text === 'string' ? c.text : ''));
    return parts.filter(Boolean).join('\n');
  }

  /** 是否已完成握手（用于 skill 层判断能否走 MCP） */
  isReady(): boolean {
    return !!this.client;
  }

  /** 调用工具（官方 tools/call），返回可读文本。 */
  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    await this.handshake();
    const result = await this.client!.callTool(
      { name, arguments: args },
      undefined,
      { timeout: REQUEST_TIMEOUT_MS },
    ) as {
      content?: Array<{ type?: string; text?: string }>;
      isError?: boolean;
      structuredContent?: unknown;
    };
    const text = (result?.content ?? [])
      .filter(c => c.type === 'text' || !c.type)
      .map(c => c.text ?? '')
      .join('\n');
    // 该文本会作为工具结果回灌给 LLM，保持英文避免英文模式下露中文
    if (result?.isError) return `Tool call failed: ${text || 'unknown error'}`;
    if (text) return text;
    if (result?.structuredContent !== undefined) return JSON.stringify(result.structuredContent);
    return JSON.stringify(result ?? {});
  }

  /** 作废当前连接，下次调用重新握手。 */
  invalidate(): void {
    const client = this.client;
    const transport = this.transport;
    this.client = null;
    this.transport = null;
    mcpDebug.sessionId = '';
    if (transport) void transport.close().catch(() => {});
    if (client) void client.close().catch(() => {});
  }
}

/** 模块级单例：会话 + 探活定时器。 */
let session: McpSession | null = null;
let sessionTimer: ReturnType<typeof setTimeout> | null = null;
let probing = false;
let stopped = false;
let toolkitRef: Toolkit | null = null;
let configRef: McpConfig | null = null;
/** 工具列表缓存（含 schema）：整 App 生命周期复用，避免每轮对话重新 handshake + tools/list */
let cachedTools: { tools: Array<{ name: string; description?: string; inputSchema?: unknown }>; at: number } | null = null;
const TOOLS_CACHE_MS = 5 * 60 * 1000; // 5 分钟，与 skill 缓存一致
/** 用户 OAuth token 缓存（askdata）：授权后或 App 启动时载入，MCP 请求同步注入 */
/** OAUTH 诊断（真机 debug 面板显示）：log 只记授权链路事件，tokenState 单独记请求状态，互不刷掉 */
export const oauthDebug = { log: '', tokenState: '' };
const OAUTH_T0 = Date.now();
export function oauthLog(s: string): void {
  const ts = `[+${((Date.now() - OAUTH_T0) / 1000).toFixed(1)}s]`;
  oauthDebug.log = (oauthDebug.log + ` ${ts}${s}`).slice(-400);
}

let oauthTokenCache: string | null = null;
/** 用户 token 的请求头名：由服务端 oauth_authorize_url 返回，不写死在客户端 */
let oauthTokenHeaderCache: string | null = null;
/** 更新 MCP 请求携带的用户 token（授权成功后调用） */
export function setMcpOAuthToken(token: string | null): void {
  oauthTokenCache = token;
  oauthLog(`setToken:${token ? token.slice(0, 6) : 'null'}`);
}
export function getMcpOAuthTokenState(): { hasToken: boolean; header: string | null } {
  return { hasToken: !!oauthTokenCache, header: oauthTokenHeaderCache };
}
/** 更新 token 请求头名（由服务端授权工具返回） */
export function setMcpOAuthTokenHeader(header: string | null): void {
  oauthTokenHeaderCache = header;
  oauthLog(`setHeader:${header}`);
}
/** 清除内存中的 token 缓存（设置页手动清除授权用） */
export function clearMcpOAuthCache(): void {
  oauthTokenCache = null;
  oauthTokenHeaderCache = null;
  oauthDebug.tokenState = '';
}

/** App 启动时从 secure-store 恢复 token 及其 header 名 */
export async function restoreMcpOAuthToken(provider = 'askdata'): Promise<void> {
  oauthTokenCache = await getOAuthToken(provider);
  oauthTokenHeaderCache = await getOAuthTokenHeader(provider) ?? config.mcp?.oauthTokenHeader ?? null;
}

/** 直接调用一个已注册的远程 MCP 工具（供本地系统工具如 oauth_login 内部调用） */
export async function callMcpToolDirect(name: string, args: Record<string, unknown>): Promise<string> {
  if (!session) throw new Error('MCP not initialized');
  return session.callTool(name, args);
}

/** 按用途动态发现 MCP 工具名（不写死具体工具名/前缀） */
export async function findMcpTool(purpose: 'oauth_authorize_url' | 'oauth_exchange_code'): Promise<string | null> {
  if (!session) return null;
  const tools = await session.listTools();
  return tools.find(t => t.name.includes(purpose))?.name ?? null;
}

/** MCP 是否已握手（skill 层据此决定走 resources 还是 REST 回退） */
export function isMcpReady(): boolean {
  return !!session && session.isReady();
}

/** 列出 MCP 资源（skill 以 skill://<name> 暴露，mimeType=text/markdown） */
export async function listMcpResources(): Promise<McpResource[]> {
  if (!session) return [];
  return session.listResources();
}

/** 读取 MCP 资源正文（skill 的 markdown 指引） */
export async function readMcpResource(uri: string): Promise<string> {
  if (!session) return '';
  return session.readResource(uri);
}

/** 统计 toolkit 里 MCP 工具数（name 带 __ 前缀）。 */
export function mcpToolCount(toolkit: Toolkit): number {
  const schemas = toolkit.getJSONSchemas() as Array<{ function?: { name?: string } }>;
  return schemas.reduce((n, s) => n + ((s.function?.name ?? '').includes('__') ? 1 : 0), 0);
}

/** 创建会话：服务端推 tools/list_changed 时，把新工具即时注册到当前 toolkit。 */
function createSession(cfg: McpConfig): McpSession {
  return new McpSession(cfg, tools => {
    const tk = toolkitRef;
    if (!tk) return;
    try {
      registerToolList(tk, cfg, tools);
    } catch (e) {
      mcpDebug.lastError = i18nT('debug.mcpToolRefreshFailed', { msg: (e as Error).message?.slice(0, 80) ?? '' });
    }
  });
}

/**
 * 把一批工具注册到 Toolkit。
 * 先移除上一批 MCP 工具（type=function 且 name 含 __），避免 list_changed 刷新时重复注册。
 */
export function registerToolList(toolkit: Toolkit, cfg: McpConfig, tools: ToolSchema[]): void {
  const tk = toolkit as unknown as { tools: Array<{ type?: string; name?: string }> };
  tk.tools = tk.tools.filter(t => !(t.type === 'function' && (t.name ?? '').includes('__')));

  for (const t of tools) {
    // 按 cfg.only 过滤（可选）
    if (cfg.only && cfg.only.length && !cfg.only.some(o => t.name.includes(o))) continue;
    const tool = {
      name: t.name,
      description: t.description ?? '',
      inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
      call: async (args: Record<string, unknown>): Promise<string> => {
        // skill 驱动：LLM 按 skill 指引调 oauth_authorize_url 时，客户端拦截弹确认框
        // （服务端工具只返回 URL，LLM 无法自己打开浏览器）。工具秒回不阻塞 LLM；
        // 用户点「去授权」后在后台完成授权，成功后自动续问本轮问题。
        if (t.name.includes('oauth_authorize_url')) {
          oauthLog('LLM调用oauth_authorize_url工具');
          const ctx = getMcpToolContext(toolkit);
          return requestOAuthLogin(ctx.question, ctx.turnId);
        }
        try {
          return await session!.callTool(t.name, args);
        } catch (e) {
          // session 失效（Session not found / expired / HTTP 404）：重建连接后重试一次
          if (isSessionError(e)) {
            session!.invalidate();
            return await session!.callTool(t.name, args);
          }
          throw e;
        }
      },
    };
    (toolkit as unknown as { registerToolFunction(t: unknown): void }).registerToolFunction(tool);
  }
  mcpDebug.count = mcpToolCount(toolkit);
  mcpDebug.clients = session ? 1 : 0;
  mcpDebug.lastError = '';
  mcpDebug.registeredAt = Date.now();
}

/** 注册 MCP 工具到 Toolkit：缓存或 tools/list → 包装成 AgentScope Tool。 */
async function registerTools(toolkit: Toolkit, cfg: McpConfig): Promise<void> {
  let tools: ToolSchema[];
  if (cachedTools && Date.now() - cachedTools.at < TOOLS_CACHE_MS) {
    // 缓存命中：跳过 tools/list；session 若尚未握手，callTool 时会自动握手
    tools = cachedTools.tools;
    mcpDebug.phase = `cached${tools.length}`;
  } else {
    if (!session) session = createSession(cfg);
    mcpDebug.phase = 'handshake';
    await session.handshake();
    mcpDebug.phase = 'listTools';
    tools = await session.listTools();
    cachedTools = { tools, at: Date.now() };
    mcpDebug.phase = `got${tools.length}`;
  }
  registerToolList(toolkit, cfg, tools);
}

/** 定时探活：listTools，失败或 Session not found 就重建 session 并重注册工具。 */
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
        await withTimeout(session.listTools(), PROBE_TIMEOUT_MS, 'probe');
      } catch {
        failed = true;
        // 重建 session 与工具（registerToolList 会先移除旧 MCP 工具，不会重复）
        try {
          session?.invalidate();
          session = createSession(cfg);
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

/** 上一次会话用的 MCP 地址：设置页改地址后检测变化并重建会话 */
let activeMcpUrl = '';

/** 初始化远程 MCP（幂等，供 RnAiHandler 每次创建 Agent 时调用）。 */
export async function initRemoteMcp(toolkit: Toolkit, cfgIn: McpConfig | undefined): Promise<void> {
  stopped = false;
  if (!cfgIn?.enabled || !cfgIn.url) {
    mcpDebug.cfg = cfgIn ? `${cfgIn.enabled ? 'on' : 'off'}:${cfgIn.url ? 'url' : 'nourl'}` : 'none';
    return;
  }
  // 设置页有显式覆盖地址时才替换；否则用传入 cfg.url（测试/正常都走默认）
  const override = getMcpUrlOverride();
  const runtimeUrl = override.trim() || cfgIn.url;
  const cfg: McpConfig = { ...cfgIn, url: runtimeUrl };
  mcpDebug.cfg = `${cfg.enabled ? 'on' : 'off'}:${runtimeUrl}`;

  const urlChanged = activeMcpUrl !== runtimeUrl;
  if (urlChanged) {
    activeMcpUrl = runtimeUrl;
    session?.invalidate();
    session = null;
  }
  // 幂等判断用 url 字符串（cfg 每轮是新对象，不能用引用相等）
  if (toolkitRef === toolkit && activeMcpUrl === runtimeUrl && session && mcpToolCount(toolkit) > 0) {
    if (!sessionTimer) scheduleSessionCheck(toolkit, cfg);
    return;
  }
  if (sessionTimer) { clearTimeout(sessionTimer); sessionTimer = null; }
  toolkitRef = toolkit;
  configRef = cfg;
  // 复用已有会话：上一轮握手过就不再重复 initialize
  if (!session) session = createSession(cfg);
  for (let attempt = 0; attempt <= MAX_RETRY; attempt++) {
    try {
      await registerTools(toolkit, cfg);
      scheduleSessionCheck(toolkit, cfg);
      return;
    } catch (e) {
      mcpDebug.lastError = i18nT('debug.mcpInitFailed', { msg: (e as Error).message?.slice(0, 100) ?? String(e) });
      mcpDebug.count = 0;
      session?.invalidate();
      session = null;
      if (attempt < MAX_RETRY) await new Promise<void>(r => setTimeout(r, 500 * (attempt + 1)));
    }
  }
}

/** 设置页改地址后主动重连（可选：不调也在下一轮对话自动重连） */
export function reconnectMcp(): void {
  activeMcpUrl = '';
  session?.invalidate();
  session = null;
}

/** MCP 状态快照（设置页「初始化/工具/技能」按钮用） */
export interface McpStatus {
  /** 是否已完成握手 */
  ready: boolean;
  /** toolkit 中已注册的 MCP 工具数 */
  tools: number;
  /** resources/list 返回的 skill 资源数 */
  resources: number;
  error: string;
}

/** 读取当前 MCP 状态（不触发网络） */
export function getMcpStatus(): McpStatus {
  return {
    ready: isMcpReady(),
    tools: toolkitRef ? mcpToolCount(toolkitRef) : 0,
    resources: mcpDebug.resources,
    error: mcpDebug.lastError,
  };
}

/**
 * 设置页主动初始化/刷新 MCP：force=true 先强制重建会话（真正重新握手）。
 * 传入的 toolkit 用于接收工具发现结果；下一轮对话会用真实 toolkit 再注册一次，session 复用。
 */
export async function initializeMcpNow(toolkit: Toolkit, force = false): Promise<McpStatus> {
  if (force) reconnectMcp();
  await initRemoteMcp(toolkit, config.mcp);
  return getMcpStatus();
}

/** App 退出时停止探活。 */
export function stopRemoteMcp(): void {
  stopped = true;
  if (sessionTimer) { clearTimeout(sessionTimer); sessionTimer = null; }
  session?.invalidate();
  session = null;
  toolkitRef = null;
  configRef = null;
}
