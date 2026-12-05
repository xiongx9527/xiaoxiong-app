/// <reference types="node" />
/**
 * skill 走 MCP resources：
 * resources/list 拿清单（含 uri）→ resources/read 读正文 →
 * resources/list_changed 清缓存后重新拉。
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
import { fetchSkillList, fetchSkillDetail, remoteSkillDebug } from '../src/core/tools/remoteSkill';

let resources = [
  { uri: 'skill://skill_a', name: 'skill_a', description: '问数、数据查询', mimeType: 'text/markdown' },
  { uri: 'skill://skill_b', name: 'skill_b', description: '购物比价', mimeType: 'text/markdown' },
  // 非 skill 的文本资源：不能被当成 skill
  { uri: 'file://readme.md', name: 'readme', description: '普通文档', mimeType: 'text/markdown' },
];
const bodies: Record<string, string> = {
  'skill://skill_a': '# Skill A\n正文A：先调 datasource_list',
  'skill://skill_b': '# Skill B\n正文B：先调搜索',
};
const sseClients = new Set<http.ServerResponse>();
let server: http.Server;
let base = '';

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

  if (req.method === 'POST' && url.pathname === '/trigger-res') {
    resources = [...resources, {
      uri: 'skill://skill_c', name: 'skill_c', description: '天气查询', mimeType: 'text/markdown',
    }];
    bodies['skill://skill_c'] = '# Skill C\n正文C';
    // 已有 skill 的正文也变了：验证通知会清正文缓存
    bodies['skill://skill_a'] = '# Skill A v2\n正文A-新版：先调 datasource_list';
    for (const c of sseClients) c.write('data: {"jsonrpc":"2.0","method":"notifications/resources/list_changed"}\n\n');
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
          capabilities: { tools: { listChanged: true }, resources: { listChanged: true } },
          serverInfo: { name: 'mock', version: '1' },
        });
      } else if (msg.method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
      } else if (msg.method === 'tools/list') {
        reply({ tools: [] });
      } else if (msg.method === 'resources/list') {
        reply({ resources });
      } else if (msg.method === 'resources/read') {
        const uri = msg.params?.uri as string;
        reply({ contents: [{ uri, mimeType: 'text/markdown', text: bodies[uri] ?? '' }] });
      } else {
        reply({ content: [{ type: 'text', text: 'ok' }] });
      }
    });
    return;
  }

  res.writeHead(404);
  res.end();
}

beforeAll(async () => {
  (globalThis as unknown as { XMLHttpRequest: unknown }).XMLHttpRequest = FakeXHR;
  server = http.createServer(handler);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;

  const tk = new Toolkit({ tools: [] });
  await initRemoteMcp(tk, { enabled: true, url: `${base}/mcp/`, keepAliveMs: 600000 } as never);
});

afterAll(async () => {
  stopRemoteMcp();
  for (const c of sseClients) c.destroy();
  sseClients.clear();
  await new Promise<void>(r => server.close(() => r()));
});

it('清单走 resources/list，只认 skill:// 前缀', async () => {
  const list = await fetchSkillList(undefined);
  expect(list.map(s => s.name).sort()).toEqual(['skill_a', 'skill_b']);
  expect(list.find(s => s.name === 'skill_a')?.uri).toBe('skill://skill_a');
  // 非 skill:// 的资源被排除
  expect(list.some(s => s.name === 'readme')).toBe(false);
  expect(remoteSkillDebug.source).toBe('mcp');
});

it('正文走 resources/read，并缓存', async () => {
  const body = await fetchSkillDetail('skill_a', undefined);
  expect(body).toContain('正文A');
  // 第二次命中 detailCache
  const again = await fetchSkillDetail('skill_a', undefined);
  expect(again).toBe(body);
});

it('resources/list_changed 后清缓存，清单与正文都更新', async () => {
  // 此时正文已在上一个用例缓存为旧版
  expect(await fetchSkillDetail('skill_a', undefined)).toContain('正文A');

  for (let i = 0; i < 20 && sseClients.size === 0; i++) await new Promise<void>(r => setTimeout(() => r(), 50));
  expect(sseClients.size).toBe(1);

  await fetch(`${base}/trigger-res`, { method: 'POST' });

  // 等通知到达 → 清正文缓存 → 重新读到新正文
  let body = '';
  for (let i = 0; i < 40; i++) {
    body = await fetchSkillDetail('skill_a', undefined);
    if (body.includes('新版')) break;
    await new Promise<void>(r => setTimeout(() => r(), 50));
  }
  expect(body).toContain('新版');

  // 清单也包含新增的 skill_c
  const list = await fetchSkillList(undefined);
  expect(list.map(s => s.name).sort()).toEqual(['skill_a', 'skill_b', 'skill_c']);
}, 20000);
