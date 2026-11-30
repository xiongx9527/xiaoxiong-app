/**
 * AgentScope TS 版 AI Handler：参照现有 gateway 的 agentService.ts 实现。
 *
 * Agent = sysPrompt（含远程 Skill 指引）+ OpenAIChatModel + Toolkit（本地工具 + MCP 工具）
 * 流式回复经 replyStream → EventType.TEXT_BLOCK_DELTA / THINKING_BLOCK_DELTA 分离，
 * 正文走 TTS，思考只做界面展示。
 *
 * 未安装 @agentscope-ai/agentscope 或 zod 时，动态加载失败，调用方回退到简单 Handler。
 */

import type { AiHandler } from '../voice/types';
import type { ToolRegistry } from './tools';
import { getRemoteSkills, skillsToPromptAddon } from '../skills/remote';
import { t } from '../i18n';
import type { ApiEndpointConfig } from '../../config';

export interface AgentScopeOptions {
  llm: ApiEndpointConfig;
  locale?: string;
  systemPrompt?: string;
}

/** 动态加载 AgentScope 模块（原生/RN 环境兼容性由实际包决定） */
function loadAgentScope() {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const agentMod = require('@agentscope-ai/agentscope/agent');
    const modelMod = require('@agentscope-ai/agentscope/model');
    const msgMod = require('@agentscope-ai/agentscope/message');
    const eventMod = require('@agentscope-ai/agentscope/event');
    const toolMod = require('@agentscope-ai/agentscope/tool');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const zod = require('zod');
    return {
      Agent: agentMod.Agent,
      OpenAIChatModel: modelMod.OpenAIChatModel,
      UserMsg: msgMod.UserMsg,
      EventType: eventMod.EventType,
      Toolkit: toolMod.Toolkit,
      z: zod.z ?? zod,
    };
  } catch {
    return null;
  }
}

/** 把 ToolRegistry 里的工具转成 AgentScope Tool（inputSchema 用 zod 宽松对象） */
function toAgentScopeTools(tools: ToolRegistry, z: any): any[] {
  return tools.list().map(info => ({
    name: info.name,
    description: info.description,
    // inputSchema 用 passthrough 对象：保留 MCP 工具原始参数约束的同时不丢失未知字段。
    inputSchema: z.object({}).passthrough(),
    call: async (args: Record<string, unknown>) => tools.call(info.name, args),
  }));
}

export function createAgentScopeHandler(
  opts: AgentScopeOptions,
  tools: ToolRegistry,
): AiHandler | null {
  const m = loadAgentScope();
  if (!m) return null;

  const model = new m.OpenAIChatModel({
    apiKey: opts.llm.apiKey,
    baseUrl: opts.llm.baseUrl,
    modelName: opts.llm.model,
    stream: true,
  });

  const buildSysPrompt = () => [
    opts.systemPrompt ?? t('ai.systemPrompt'),
    skillsToPromptAddon(getRemoteSkills()),
  ].filter(Boolean).join('\n');

  const agent = new m.Agent({
    name: 'Xiaoxiong',
    sysPrompt: buildSysPrompt(),
    model,
    toolkit: new m.Toolkit({ tools: toAgentScopeTools(tools, m.z) }),
  });

  return async (text, ctx) => {
    // 每轮刷新远程 Skill 指引（与现有 gateway refreshNowPlaying 同思路）
    ;(agent as unknown as { _sysPrompt: string })._sysPrompt = buildSysPrompt();

    const stream = agent.replyStream({
      msgs: m.UserMsg({ name: 'user', content: text }),
    });
    let full = '';
    for await (const ev of stream) {
      if (ctx.signal.aborted) break;
      if (ev.type === m.EventType.TEXT_BLOCK_DELTA) {
        full += ev.delta ?? '';
        ctx.emit({
          type: 'llmDelta', sessionId: ctx.sessionId, timestamp: Date.now(), text: ev.delta ?? '',
        });
      } else if (ev.type === m.EventType.THINKING_BLOCK_DELTA) {
        ctx.emit({
          type: 'llmDelta', sessionId: ctx.sessionId, timestamp: Date.now(),
          text: ev.delta ?? '', metadata: { channel: 'thinking' },
        });
      }
    }
    return full;
  };
}
