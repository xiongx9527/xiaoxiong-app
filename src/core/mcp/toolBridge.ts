/**
 * MCP → ToolRegistry 桥接：把 model-proxy MCP 网关里启用的小工具注册成本地工具，
 * AI Handler / 嵌入式 Node.js 都能通过统一的 callTool 调用。
 */

import type { ToolRegistry } from '../ai/tools';
import { McpClient, type McpToolInfo } from './client';

/** 名称前缀，避免与本地注册的 Skill/工具冲突 */
export const MCP_TOOL_PREFIX = 'mcp__';

export async function registerMcpTools(
  client: McpClient,
  tools: ToolRegistry,
  opts: { prefix?: string; only?: string[] } = {},
): Promise<McpToolInfo[]> {
  const prefix = opts.prefix ?? MCP_TOOL_PREFIX;
  const list = await client.listTools();
  const picked = opts.only?.length ? list.filter(t => opts.only!.includes(t.name)) : list;

  for (const t of picked) {
    tools.register({
      name: `${prefix}${t.name}`,
      source: 'mcp',
      description: t.description ?? `MCP 工具: ${t.name}`,
      parameters: t.inputSchema ?? { type: 'object', properties: {} },
      execute: async (args) => {
        const text = await client.callTool(t.name, args);
        try { return JSON.parse(text); } catch { return text; }
      },
    });
  }
  return picked;
}
