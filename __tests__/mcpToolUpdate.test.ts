/**
 * MCP 工具注册更新逻辑：
 * 服务端推 tools/list_changed 后重新注册时，必须先清掉上一批 MCP 工具再注册，
 * 不能累加、不能误删本地工具。
 */
jest.mock('../src/core/auth/oauthToken', () => ({
  getOAuthToken: jest.fn(async () => null),
  getOAuthTokenHeader: jest.fn(async () => null),
  saveOAuthToken: jest.fn(async () => {}),
  saveOAuthTokenHeader: jest.fn(async () => {}),
}));
jest.mock('../src/core/auth/oauthFlow', () => ({
  runOAuthLogin: jest.fn(async () => ''),
  requestOAuthLogin: jest.fn(() => ''),
  getMcpToolContext: jest.fn(() => ({ question: '', turnId: -1 })),
  setMcpToolContext: jest.fn(),
  setOAuthSuccessHandler: jest.fn(),
}));
jest.mock('../src/core/storage', () => ({
  storage: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => {}) },
}));

import { Toolkit } from '@agentscope-ai/agentscope/tool';
import { registerToolList } from '../src/core/tools/mcpTool';

type Cfg = Parameters<typeof registerToolList>[1];

function schema(name: string) {
  return { name, description: `${name} 描述`, inputSchema: { type: 'object', properties: {} } };
}

function toolNames(toolkit: Toolkit): string[] {
  const tools = (toolkit as unknown as { tools: Array<{ name?: string; type?: string }> }).tools;
  return tools.filter(t => t.type === 'function' && (t.name ?? '').includes('__')).map(t => t.name as string).sort();
}

function allNames(toolkit: Toolkit): string[] {
  return (toolkit as unknown as { tools: Array<{ name?: string }> }).tools.map(t => t.name as string);
}

describe('registerToolList 工具更新', () => {
  const cfg = { url: 'http://localhost/mcp/' } as Cfg;

  it('重复注册不会累加（先清后注册）', () => {
    const tk = new Toolkit({ tools: [] });

    registerToolList(tk, cfg, [schema('a__one'), schema('a__two')]);
    expect(toolNames(tk)).toEqual(['a__one', 'a__two']);

    // 模拟 list_changed：服务端新增一个工具
    registerToolList(tk, cfg, [schema('a__one'), schema('a__two'), schema('a__three')]);
    expect(toolNames(tk)).toEqual(['a__one', 'a__three', 'a__two']);

    // 再刷新一次，数量不变（不会重复注册）
    registerToolList(tk, cfg, [schema('a__one'), schema('a__two'), schema('a__three')]);
    expect(toolNames(tk)).toHaveLength(3);
  });

  it('服务端删除工具后本地同步删除', () => {
    const tk = new Toolkit({ tools: [] });
    registerToolList(tk, cfg, [schema('a__one'), schema('a__two')]);
    registerToolList(tk, cfg, [schema('a__one')]);
    expect(toolNames(tk)).toEqual(['a__one']);
  });

  it('本地工具（名称不含 __）不受影响', () => {
    const local = {
      type: 'function',
      name: 'get_current_time',
      description: '本地时间',
      inputSchema: { type: 'object', properties: {} },
      call: async () => '',
    };
    const tk = new Toolkit({ tools: [local as never] });

    registerToolList(tk, cfg, [schema('a__one')]);
    expect(allNames(tk)).toContain('get_current_time');

    // 工具全被删掉时，本地工具仍在
    registerToolList(tk, cfg, []);
    expect(allNames(tk)).toContain('get_current_time');
    expect(toolNames(tk)).toHaveLength(0);
  });
});
