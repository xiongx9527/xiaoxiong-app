/// <reference types="node" />
/**
 * 端到端：服务端推 notifications/tools/list_changed → SSE 流 → SDK 自动重新 list
 * → createSession 回调 → registerToolList → 当前 toolkit 的工具实时更新。
 *
 * 用本地 mock MCP 服务端（真实 HTTP + SSE），XHR 用 fetch 流驱动模拟 RN 增量行为。
 */
jest.mock('../src/core/auth/oauthToken', () => ({
  getOAuthToken: jest.fn(async () => null),
  getOAuthTokenHeader: jest.fn(async () => null),
  saveOAuthToken: jest.fn(async () => {}),
  saveOAuthTokenHeader: jest.fn(async () => {}),
}));
jest.mock('../src/core/auth/oauthFlow', () => ({
  runOAuthLogin: jest.fn(async () => ''),
}));
jest.mock('../src/core/storage', () => ({
  storage: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => {}) },
}));

import http from 'http';
import { Toolkit } from '@agentscope-ai/agentscope/tool';
import { initRemoteMcp, stopRemoteMcp } from '../src/core/tools/mcpTool';

let tools = [
  { name: 'alpha__one', description: '工具一', inputSchema: { type: 'object', properties: {} } },
  { name: 'alpha__two', description: '工具二', inputSchema: { type: 'object', properties: {} } },
];
const sseClients = new Set<http.ServerResponse>();
let server: http.Server;
let base = '';

/** 模拟 RN XHR：onprogress + responseText 累积 */
class FakeXHR {
  onprogress: (() => void) | null = null;
  onloadend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  responseText = '';
  status = 0;
  responseType = '';
  private method = '';
  private url = '';
  private headers: Record<string, string> = {};
  private ac = new AbortController();
  open(m: string, u: string) { this.method = m; this.url = u; }
  setRequestHeader(k: string, v: string) { this.headers[k] = v; }
  abort() { this.ac.abort(); }
  send() {
    fetch(this.url, { method: this.method, headers: this.headers, signal: this.ac.signal })
      .then(async res => {
        this.status = res.status;
        if (!res.body) { this.onloadend?.(); return; }
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) { this.onloadend?.(); break; }
          this.responseText += dec.decode(value, { stream: true });
          this.onprogress?.();
        }
      })
      .catch(() => this.onerror?.());
  }
}

function handler(req: http.IncomingMessage, res: http.ServerResponse): void {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');

  if (req.method === 'GET' && url.pathname === '/mcp/') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': connected\n\n');
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/trigger') {
    tools = [...tools, { name: `alpha__added_${tools.length}`, description: '新增', inputSchema: { type: 'object', properties: {} } }];
    for (const c of sseClients) c.write('data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
    return;
  }

  if (req.method === 'POST' && url.pathname === '/mcp/') {
    let body = '';
    req.on('data', (d: Buffer) => { body += d.toString(); });
    req.on('end', () => {
      const msg = JSON.parse(body || '{}');
      const reply = (result: unknown) => {
        res.writeHead(200, { 'Content-Type': 'application/json', 'mcp-session-id': 'mock-session' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
      };
      if (msg.method === 'initialize') {
        reply({
          protocolVersion: '2025-06-18',
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: 'mock', version: '1' },
        });
      } else if (msg.method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
      } else if (msg.method === 'tools/list') {
        reply({ tools });
      } else {
        reply({ content: [{ type: 'text', text: 'ok' }] });
      }
    });
    return;
  }

  res.writeHead(404);
  res.end();
}

function mcpToolNames(toolkit: Toolkit): string[] {
  const list = (toolkit as unknown as { tools: Array<{ name?: string; type?: string }> }).tools;
  return list.filter(t => t.type === 'function' && (t.name ?? '').includes('__')).map(t => t.name as string);
}

beforeAll(async () => {
  (globalThis as unknown as { XMLHttpRequest: unknown }).XMLHttpRequest = FakeXHR;
  server = http.createServer(handler);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  stopRemoteMcp();
  for (const c of sseClients) c.destroy();
  sseClients.clear();
  await new Promise<void>(r => server.close(() => r()));
});

it('收到 list_changed 后 toolkit 工具实时更新', async () => {
  const tk = new Toolkit({ tools: [] });
  await initRemoteMcp(tk, { enabled: true, url: `${base}/mcp/`, keepAliveMs: 600000 } as never);

  expect(mcpToolNames(tk).sort()).toEqual(['alpha__one', 'alpha__two']);

  // 等 SSE 流建立
  for (let i = 0; i < 20 && sseClients.size === 0; i++) await new Promise<void>(r => setTimeout(() => r(), 50));
  expect(sseClients.size).toBe(1);

  await fetch(`${base}/trigger`, { method: 'POST' });

  for (let i = 0; i < 40 && mcpToolNames(tk).length !== 3; i++) await new Promise<void>(r => setTimeout(() => r(), 50));

  expect(mcpToolNames(tk).sort()).toEqual(['alpha__added_2', 'alpha__one', 'alpha__two']);
}, 20000);
