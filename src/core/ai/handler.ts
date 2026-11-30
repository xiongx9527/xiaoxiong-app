/**
 * 默认 AI Handler：Skill 路由优先，其次工具调用，最后回退到传入的 LLM。
 * 业务方可完全替换此函数，实现自己的 AI 逻辑。
 */

import type { AiHandler, ILlm } from '../voice/types';
import { ToolRegistry } from './tools';
import { SkillRouter } from './skills';
import { getRemoteSkills, skillsToPromptAddon } from '../skills/remote';

export interface HandlerDeps {
  llm: ILlm;
  tools: ToolRegistry;
  skills: SkillRouter;
}

export function createAiHandler(deps: HandlerDeps): AiHandler {
  const { llm, tools, skills } = deps;
  return async (text, ctx) => {
    const callTool = (name: string, args: Record<string, unknown>) => tools.call(name, args);

    // 1) Skill 命中则直接返回其处理结果（不经过 LLM）
    const skillReply = await skills.dispatch(text, { callTool });
    if (skillReply !== undefined) return skillReply;

    // 2) 工具调用：把工具清单放进上下文，由 LLM 决定是否调用。
    //    简化实现：把工具描述拼入 prompt；生产环境应使用原生 function calling。
    const toolPrompt = tools.toOpenAiTools().length
      ? `\n可用工具: ${JSON.stringify(tools.toOpenAiTools())}`
      : '';
    // 远程 Skill 指引注入（与 AgentScope Handler 一致，渐进披露）
    const skillAddon = skillsToPromptAddon(getRemoteSkills());
    const prompt = [skillAddon, text, toolPrompt].filter(Boolean).join('\n');
    return llm.generate(prompt, token => ctx.emit({
      type: 'llmDelta', sessionId: ctx.sessionId, timestamp: Date.now(), text: token,
    }), ctx.signal);
  };
}
