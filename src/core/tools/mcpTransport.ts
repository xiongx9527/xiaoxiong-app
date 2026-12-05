/**
 * RN 专用 MCP Transport（配合官方 @modelcontextprotocol/sdk 的 Client）。
 *
 * 两条通道：
 *  1. POST：发 JSON-RPC 请求，读响应（application/json 或 text/event-stream）。
 *     官方 StreamableHTTPClientTransport 依赖 response.body 是真 ReadableStream，
 *     RN Hermes 没有；MCP 的 POST 响应发完即关连接，所以 fetch + response.text() 一次读完即可。
 *  2. GET SSE 长连接：接收服务端主动推送（notifications/tools/list_changed 等）。
 *     这条流不会结束，fetch 读不到增量，改用 RN 的 XMLHttpRequest：设置 onprogress 后
 *     原生会推 didReceiveNetworkIncrementalData，responseText 逐步增长，按 offset 取新增部分解析。
 *
 * 协议层（initialize 握手、版本协商、请求 id 匹配、超时、通知分发、list_changed 处理）
 * 全部由官方 Client 负责，这里只做「发出去 / 收回来」。
 */
import type { Transport, TransportSendOptions } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

/** 单次 HTTP 请求超时（工具调用可能较慢，与手写客户端保持一致） */
const SEND_TIMEOUT_MS = 15000;
/** SSE 断线重连：指数退避，最多 30s，连续失败 5 次后停（下次握手会重新建立） */
const SSE_MAX_ATTEMPT = 5;
const SSE_MAX_DELAY_MS = 30000;

function fetchWithTimeout(url: string, init: RequestInit, ms: number): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      // 内部诊断串保持英文：该错误会作为工具结果回灌给 LLM，英文模式下避免露中文
      reject(new Error(`MCP request timeout: ${init.method ?? 'POST'}`));
    }, ms);
    fetch(url, init).then(
      res => { if (!done) { done = true; clearTimeout(timer); resolve(res); } },
      err => { if (!done) { done = true; clearTimeout(timer); reject(err); } },
    );
  });
}

/** 解析一段完整 SSE 文本（POST 响应一次读完时用）：按空行分隔事件，拼接多行 data。 */
function parseSseMessages(text: string): unknown[] {
  const out: unknown[] = [];
  let dataLines: string[] = [];
  const flush = () => {
    if (!dataLines.length) return;
    const raw = dataLines.join('\n');
    dataLines = [];
    try {
      out.push(JSON.parse(raw));
    } catch {
      // 非 JSON 的 data 行（心跳等）忽略
    }
  };
  for (const line of text.split(/\r?\n/)) {
    if (line === '') { flush(); continue; }
    if (line.startsWith(':')) continue; // SSE 注释/心跳
    if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
    // event:/id:/retry: 与 JSON-RPC 无关，忽略
  }
  flush();
  return out;
}

function parseJsonMessages(text: string): unknown[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const parsed = JSON.parse(trimmed);
  return Array.isArray(parsed) ? parsed : [parsed];
}

export class RnMcpTransport implements Transport {
  sessionId?: string;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage, extra?: unknown) => void;

  private protocolVersion = '';
  private closed = false;
  private closeNotified = false;

  // ---- GET SSE 长连接状态 ----
  private sseXhr: XMLHttpRequest | null = null;
  private sseOffset = 0;
  private sseBuffer = '';
  private sseData: string[] = [];
  private sseReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private sseAttempt = 0;

  /**
   * @param url MCP 端点
   * @param buildHeaders 每次请求前生成请求头（含 Authorization / 用户 token / 自定义头）
   */
  constructor(
    private readonly url: string,
    private readonly buildHeaders: () => Record<string, string>,
  ) {}

  async start(): Promise<void> {
    this.closed = false;
  }

  /**
   * 官方 Client 在 initialize 成功后回调：此时 session id 与协议版本都已就绪，
   * 是建立 GET SSE 流（MCP 规范要求 initialize 之后才能订阅）的正确时机。
   */
  setProtocolVersion(version: string): void {
    this.protocolVersion = version;
    this.openSseStream();
  }

  async send(message: JSONRPCMessage, _options?: TransportSendOptions): Promise<void> {
    if (this.closed) throw new Error('MCP transport closed');
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...this.buildHeaders(),
    };
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;
    if (this.protocolVersion) headers['mcp-protocol-version'] = this.protocolVersion;

    const res = await fetchWithTimeout(
      this.url,
      { method: 'POST', headers, body: JSON.stringify(message) },
      SEND_TIMEOUT_MS,
    );

    // 服务端在 initialize 响应头里下发 session id
    const sid = res.headers?.get?.('mcp-session-id');
    if (sid) this.sessionId = sid;

    // 通知（notifications/*）返回 202/204，无响应体
    if (res.status === 202 || res.status === 204) return;

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`MCP HTTP ${res.status}: ${text.slice(0, 200)}`);
    }

    const contentType = res.headers?.get?.('content-type') ?? '';
    // 后台消费响应体：SDK 通过 onmessage 回调匹配请求，不阻塞 send
    void this.consume(res, contentType);
  }

  private async consume(res: Response, contentType: string): Promise<void> {
    try {
      const text = await res.text();
      const messages = contentType.includes('text/event-stream')
        ? parseSseMessages(text)
        : parseJsonMessages(text);
      for (const msg of messages) {
        if (this.closed) return;
        try {
          this.onmessage?.(msg as JSONRPCMessage);
        } catch (e) {
          this.onerror?.(e as Error);
        }
      }
    } catch (e) {
      if (!this.closed) this.onerror?.(e as Error);
    }
  }

  // ---------------- GET SSE 长连接 ----------------

  /**
   * 建立 GET SSE 流。只有 RN 有 XMLHttpRequest 时才走这条路（Node 测试环境跳过，
   * 不影响 POST 主流程与工具调用）。
   */
  private openSseStream(): void {
    if (this.closed || this.sseXhr) return;
    if (typeof XMLHttpRequest === 'undefined') return;
    if (!this.sessionId) return;

    const xhr = new XMLHttpRequest();
    this.sseXhr = xhr;
    this.sseOffset = 0;
    this.sseBuffer = '';
    this.sseData = [];

    try {
      xhr.open('GET', this.url);
      xhr.responseType = 'text';
      const headers: Record<string, string> = {
        ...this.buildHeaders(),
        Accept: 'text/event-stream', // 必须覆盖 buildHeaders 里的 application/json
      };
      delete headers['Content-Type']; // GET 无 body
      headers['mcp-session-id'] = this.sessionId;
      if (this.protocolVersion) headers['mcp-protocol-version'] = this.protocolVersion;
      for (const k of Object.keys(headers)) xhr.setRequestHeader(k, headers[k]);
    } catch (e) {
      this.onerror?.(e as Error);
      this.sseXhr = null;
      return;
    }

    xhr.onprogress = () => {
      if (this.closed) return;
      const text = xhr.responseText ?? '';
      if (text.length <= this.sseOffset) return;
      const chunk = text.slice(this.sseOffset);
      this.sseOffset = text.length;
      this.sseAttempt = 0; // 收到数据即认为连接健康
      this.feedSse(chunk);
    };
    xhr.onerror = () => this.handleSseClosed(xhr, 0);
    xhr.onloadend = () => this.handleSseClosed(xhr, xhr.status);

    try {
      xhr.send();
    } catch (e) {
      this.onerror?.(e as Error);
      this.sseXhr = null;
    }
  }

  private handleSseClosed(xhr: XMLHttpRequest, status: number): void {
    if (this.sseXhr !== xhr) return;
    this.sseXhr = null;
    if (this.closed) return;
    // 服务端明确不支持 GET 流（405/404/400）或 session 失效：不再重连，交给 POST 侧重建
    if (status === 400 || status === 404 || status === 405) return;
    this.scheduleSseReconnect();
  }

  private scheduleSseReconnect(): void {
    if (this.closed || this.sseReconnectTimer) return;
    if (this.sseAttempt >= SSE_MAX_ATTEMPT) return;
    const delay = Math.min(1000 * 2 ** this.sseAttempt, SSE_MAX_DELAY_MS);
    this.sseAttempt += 1;
    this.sseReconnectTimer = setTimeout(() => {
      this.sseReconnectTimer = null;
      this.openSseStream();
    }, delay);
  }

  /** 增量喂入 SSE 文本：按行切，空行结束一个事件。 */
  private feedSse(chunk: string): void {
    this.sseBuffer += chunk;
    let idx = this.sseBuffer.indexOf('\n');
    while (idx >= 0) {
      let line = this.sseBuffer.slice(0, idx);
      this.sseBuffer = this.sseBuffer.slice(idx + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line === '') {
        this.flushSseEvent();
      } else if (line.startsWith(':')) {
        // SSE 注释/心跳
      } else if (line.startsWith('data:')) {
        this.sseData.push(line.slice(5).replace(/^ /, ''));
      }
      idx = this.sseBuffer.indexOf('\n');
    }
  }

  private flushSseEvent(): void {
    if (!this.sseData.length) return;
    const raw = this.sseData.join('\n');
    this.sseData = [];
    try {
      const msg = JSON.parse(raw) as JSONRPCMessage;
      this.onmessage?.(msg);
    } catch {
      // 非法 JSON 忽略
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.sseReconnectTimer) {
      clearTimeout(this.sseReconnectTimer);
      this.sseReconnectTimer = null;
    }
    const xhr = this.sseXhr;
    this.sseXhr = null;
    if (xhr) {
      try { xhr.abort(); } catch { /* ignore */ }
    }
    if (this.closeNotified) return;
    this.closeNotified = true;
    this.onclose?.();
  }
}
