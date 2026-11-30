/**
 * MCP 客户端：支持两种传输协议，对接 model-proxy 的 MCP 网关。
 *
 * 1) SSE（sse）：GET /mcp/sse 建会话 → endpoint 事件 → POST JSON-RPC
 * 2) Streamable HTTP（streamable-http）：POST /mcp 直接发 JSON-RPC，
 *    响应可能是 application/json 或 text/event-stream（按 Accept 头协商）
 *
 * 统一暴露 initialize / tools/list / tools/call。
 */

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export type McpTransport = 'sse' | 'streamable-http';

interface RpcResponse {
  jsonrpc?: string;
  id?: number;
  result?: unknown;
  error?: { code?: number; message?: string };
}

let seq = 0;

export interface McpClientOptions {
  /** sseUrl: 完整 SSE 地址；httpUrl: Streamable HTTP 地址 */
  url: string;
  transport?: McpTransport;
  apiKey?: string;
  /** Streamable HTTP 是否以 SSE 返回（默认 true，兼容流式工具） */
  httpSseResponse?: boolean;
}

export class McpClient {
  readonly transport: McpTransport;
  private endpoint: string | null = null;
  private sessionId: string | null = null;
  private abort: AbortController | null = null;
  private pending = new Map<number, (r: RpcResponse) => void>();
  private connected = false;
  private readonly url: string;
  private readonly apiKey?: string;
  private readonly httpSseResponse: boolean;

  constructor(opts: McpClientOptions | string, apiKey?: string) {
    if (typeof opts === 'string') {
      this.url = opts;
      this.transport = 'sse';
      this.apiKey = apiKey;
      this.httpSseResponse = true;
    } else {
      this.url = opts.url;
      this.transport = opts.transport ?? 'sse';
      this.apiKey = opts.apiKey;
      this.httpSseResponse = opts.httpSseResponse ?? true;
    }
  }

  get isConnected(): boolean { return this.connected; }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
      ...extra,
    };
  }

  async connect(): Promise<void> {
    if (this.connected) return;
    if (this.transport === 'sse') {
      await this.connectSse();
    } else {
      // Streamable HTTP：initialize 握手，必须从响应头拿 mcp-session-id，
      // 后续所有请求带上该头（与现有 gateway 的 mcpToolCatalog 一致）。
      const id = ++seq;
      const res = await fetch(this.url, {
        method: 'POST',
        headers: this.headers({
          'content-type': 'application/json',
          Accept: 'application/json, text/event-stream',
        }),
        body: JSON.stringify({
          jsonrpc: '2.0', id, method: 'initialize',
          params: {
            protocolVersion: '2024-11-05', capabilities: {},
            clientInfo: { name: 'xiaoxiong-app', version: '0.1.0' },
          },
        }),
      });
      if (!res.ok) throw new Error(`MCP 握手 HTTP ${res.status}`);
      this.sessionId = res.headers.get('mcp-session-id');
      if (!this.sessionId) throw new Error('MCP 握手缺少 mcp-session-id');
      const body = await res.text();
      let found = false;
      for (const line of body.split('\n')) {
        const text = line.startsWith('data:') ? line.slice(5).trim() : line.trim();
        if (!text.startsWith('{')) continue;
        try {
          const rpc = JSON.parse(text) as RpcResponse;
          if (rpc.id === id) { this.unwrap(rpc); found = true; }
        } catch { /* ignore */ }
      }
      if (!found) throw new Error('MCP 握手响应异常');
      this.connected = true;
    }
  }

  private async connectSse(): Promise<void> {
    this.abort = new AbortController();
    const res = await fetch(this.url, {
      headers: this.headers({ Accept: 'text/event-stream' }),
      signal: this.abort.signal,
    });
    if (!res.ok || !res.body) throw new Error(`MCP SSE ${res.status}`);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split('\n\n');
          buffer = parts.pop() ?? '';
          for (const part of parts) {
            const lines = part.split('\n');
            const event = lines.find(l => l.startsWith('event:'))?.slice(6).trim();
            const data = lines.filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n');
            if (!data) continue;
            if (event === 'endpoint') {
              this.endpoint = data;
              this.connected = true;
            } else {
              this.dispatchRpc(data);
            }
          }
        }
      } catch { /* 连接关闭 */ }
      this.connected = false;
    })();

    for (let i = 0; i < 50 && !this.endpoint; i++) {
      await new Promise(r => setTimeout(r, 100));
    }
    if (!this.endpoint) throw new Error('MCP endpoint 事件未收到');
  }

  private dispatchRpc(data: string): void {
    try {
      const rpc = JSON.parse(data) as RpcResponse;
      if (rpc.id != null) {
        const cb = this.pending.get(rpc.id);
        if (cb) { this.pending.delete(rpc.id); cb(rpc); }
      }
    } catch { /* 非 JSON 事件忽略 */ }
  }

  private async rpcOverSse(method: string, params?: Record<string, unknown>): Promise<unknown> {
    if (!this.endpoint) throw new Error('MCP 未连接');
    const id = ++seq;
    const url = new URL(this.endpoint, this.url).toString();
    const promise = new Promise<RpcResponse>(resolve => this.pending.set(id, resolve));
    const res = await fetch(url, {
      method: 'POST',
      headers: this.headers({ 'content-type': 'application/json' }),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    if (!res.ok) { this.pending.delete(id); throw new Error(`MCP RPC ${res.status}`); }
    return this.awaitReply(id, promise);
  }

  private async rpcOverHttp(method: string, params?: Record<string, unknown>): Promise<unknown> {
    const id = ++seq;
    const res = await fetch(this.url, {
      method: 'POST',
      headers: this.headers({
        'content-type': 'application/json',
        Accept: this.httpSseResponse ? 'application/json, text/event-stream' : 'application/json',
        ...(this.sessionId ? { 'mcp-session-id': this.sessionId } : {}),
      }),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    if (!res.ok) throw new Error(`MCP HTTP ${res.status}`);
    const ctype = res.headers.get('content-type') ?? '';
    if (ctype.includes('text/event-stream') && res.body) {
      const text = await res.text();
      for (const part of text.split('\n\n')) {
        const data = part.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n');
        if (!data) continue;
        try {
          const rpc = JSON.parse(data) as RpcResponse;
          if (rpc.id === id) return this.unwrap(rpc);
        } catch { /* ignore */ }
      }
      throw new Error('MCP HTTP SSE 无匹配响应');
    }
    const rpc = (await res.json()) as RpcResponse;
    return this.unwrap(rpc);
  }

  private async awaitReply(id: number, promise: Promise<RpcResponse>): Promise<unknown> {
    const reply = await Promise.race([
      promise,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('MCP RPC 超时')), 30000)),
    ]);
    return this.unwrap(reply);
  }

  private unwrap(rpc: RpcResponse): unknown {
    if (rpc.error) throw new Error(`MCP ${rpc.error.code}: ${rpc.error.message}`);
    return rpc.result;
  }

  private async rpc(method: string, params?: Record<string, unknown>): Promise<unknown> {
    return this.transport === 'sse'
      ? this.rpcOverSse(method, params)
      : this.rpcOverHttp(method, params);
  }

  async listTools(): Promise<McpToolInfo[]> {
    const result = await this.rpc('tools/list', {}) as { tools?: McpToolInfo[] };
    return result.tools ?? [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await this.rpc('tools/call', { name, arguments: args }) as {
      content?: Array<{ text?: string; type?: string }>;
      isError?: boolean;
    };
    const texts = (result.content ?? []).map(c => c.text ?? '').filter(Boolean);
    const joined = texts.join('\n');
    if (result.isError) throw new Error(joined || 'MCP 工具调用失败');
    return joined;
  }

  close(): void { this.abort?.abort(); this.connected = false; }
}
