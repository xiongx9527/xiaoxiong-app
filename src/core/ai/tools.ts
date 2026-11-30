/**
 * 工具注册表：本地工具与远程 MCP 工具统一收敛在这里。
 *
 * 命名约定：
 * - 本地工具：原名（如 get_weather）
 * - 远程 MCP 工具：mcp__ 前缀（如 mcp__get_weather），由 toolBridge 自动加
 *
 * LLM / 嵌入式 Node.js / Skill 都通过 callTool(name, args) 调用，不关心来源。
 */

export type ToolSource = 'local' | 'mcp';

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<unknown> | unknown;
  /** 来源标记，默认 local；mcp 由 registerMcpTools 写入 */
  source?: ToolSource;
}

export interface ToolInfo {
  name: string;
  description: string;
  source: ToolSource;
}

export class ToolRegistry {
  private tools = new Map<string, ToolDefinition>();

  register(tool: ToolDefinition): void {
    this.tools.set(tool.name, { source: 'local', ...tool });
  }

  async call(name: string, args: Record<string, unknown>): Promise<unknown> {
    const tool = this.tools.get(name);
    if (!tool) throw new Error(`未注册工具: ${name}`);
    return tool.execute(args);
  }

  has(name: string): boolean { return this.tools.has(name); }

  /** 列出全部工具（含来源），便于管理页/调试展示 */
  list(): ToolInfo[] {
    return [...this.tools.values()].map(t => ({
      name: t.name, description: t.description, source: t.source ?? 'local',
    }));
  }

  listBySource(source: ToolSource): ToolInfo[] {
    return this.list().filter(t => t.source === source);
  }

  remove(name: string): void { this.tools.delete(name); }

  /** 生成给 LLM 的工具清单（OpenAI tools 格式） */
  toOpenAiTools(): Array<{
    type: 'function';
    function: { name: string; description: string; parameters: Record<string, unknown> };
  }> {
    return [...this.tools.values()].map(t => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
  }
}
