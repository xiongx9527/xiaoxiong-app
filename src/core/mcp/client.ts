/**
 * MCP 客户端：基于 AgentScope TS 的 HTTPMCPClient（不再手写协议）。
 *
 * HTTPMCPClient 原生支持两种传输：transportType: 'sse' | 'streamable-http'，
 * 会话(session-id)、initialize、JSON-RPC 全由 SDK 管理；工具发现经 Toolkit。
 *
 * 额外职责（参照现有 gateway）：
 * - 定时探活：listTools() 检测 session 是否失效（服务端重启会抛 Session not found）
 * - 失效重连：close() + connect()，工具由 Toolkit 的 getClient 自动拿到新连接
 */

import type { McpToolInfo } from './types';

export type McpTransport = 'sse' | 'streamable-http';

export interface McpClientOptions {
  name: string;
  url: string;
  transport?: McpTransport;
  headers?: Record<string, string>;
  /** 探活间隔毫秒，默认 30000；0 关闭 */
  keepAliveMs?: number;
  onReconnect?: () => void;
  debug?: boolean;
}

/** AgentScope MCP 客户端的动态加载（未安装时返回 null，由上层层决定降级） */
function loadAgentScopeMcp() {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('@agentscope-ai/agentscope/mcp');
  } catch {
    return null;
  }
}

export class McpClient {
  readonly transport: McpTransport;
  private client: any = null;
  private toolkit: any = null;
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  private connected = false;
  private readonly opts: McpClientOptions;
  private readonly keepAliveMs: number;

  constructor(opts: McpClientOptions) {
    this.opts = opts;
    this.transport = opts.transport ?? 'streamable-http';
    this.keepAliveMs = opts.keepAliveMs ?? 30000;
  }

  get isConnected(): boolean { return this.connected; }

  private load(): any {
    if (this.client) return this;
    const m = loadAgentScopeMcp();
    if (!m?.HTTPMCPClient) throw new Error('AgentScope HTTPMCPClient 不可用（未安装 @agentscope-ai/agentscope）');
    const transportOpts = this.opts.headers
      ? { requestInit: { headers: this.opts.headers } }
      : undefined;
    this.client = new m.HTTPMCPClient({
      name: this.opts.name,
      transportType: this.transport,
      url: this.opts.url,
      transportOpts,
    });
    return this;
  }

  /** 连接并用 Toolkit 注册 MCP 工具（Toolkit 由 AgentScope 提供） */
  async connect(): Promise<void> {
    this.load();
    await this.client.connect();
    // Toolkit 注册：注册后 AgentScope 自动发现并管理工具
    // （registerMCPClient 由 AgentScope Toolkit 提供，签名与现有 gateway 一致）
    if (!this.toolkit) {
      const { Toolkit } = require('@agentscope-ai/agentscope/tool');
      this.toolkit = new Toolkit({ tools: [] });
    }
    await this.toolkit.registerMCPClient({ client: this.client });
    this.connected = true;
    this.startKeepAlive();
  }

  /** 定时探活：listTools 检测 session；失效则重连 */
  private startKeepAlive(): void {
    if (this.keepAliveMs <= 0 || this.keepAliveTimer) return;
    this.keepAliveTimer = setInterval(() => {
      void this.probe();
    }, this.keepAliveMs);
  }

  private async probe(): Promise<void> {
    if (!this.connected || !this.client) return;
    try {
      await this.client.listTools();
    } catch {
      // session 失效或服务不可达：重连（工具由 Toolkit getClient 自动拿到新连接）
      await this.reconnect();
    }
  }

  async reconnect(): Promise<void> {
    if (!this.client) return;
    this.connected = false;
    await this.client.close();
    await this.client.connect();
    this.connected = true;
    this.opts.onReconnect?.();
  }

  /** 工具发现（经 AgentScope 客户端） */
  async listTools(): Promise<McpToolInfo[]> {
    this.load();
    const tools = await this.client.listTools();
    return (tools ?? []).map((t: any) => ({
      name: typeof t.name === 'string' ? t.name : String(t.name ?? ''),
      description: typeof t.description === 'string' ? t.description : undefined,
      inputSchema: t.inputSchema,
    }));
  }

  /** 工具调用（经 AgentScope 客户端，session 由 SDK 维护） */
  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    this.load();
    const result = await this.client.callTool({ name, arguments: args });
    const parts = (result?.content ?? []).map((c: any) => c.text ?? '').filter(Boolean);
    const joined = parts.join('\n');
    if (result?.isError) throw new Error(joined || 'MCP 工具调用失败');
    return joined;
  }

  /** 交给 AgentScope Toolkit（供 Agent 的 function calling 用） */
  getToolkit(): any { return this.toolkit; }

  close(): void {
    if (this.keepAliveTimer) { clearInterval(this.keepAliveTimer); this.keepAliveTimer = null; }
    void this.client?.close?.();
    this.client = null;
    this.connected = false;
  }
}
