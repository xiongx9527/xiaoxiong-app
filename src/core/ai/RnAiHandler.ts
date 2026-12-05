/**
 * AI Handler 的 RN 侧实现：充分使用 AgentScope。
 *
 * 用 AgentScope 真正的 Agent 类做 Agent 编排：
 * - 系统提示 + 多轮 context + 工具/技能（Toolkit）都由 Agent 管理
 * - replyStream() 产出 AgentEvent 流，TEXT_BLOCK_DELTA 是模型增量文本
 * - 按句回调 onSentence → 边生成边合成 TTS
 *
 * 底层模型用 RnChatModel（继承 AgentScope 的 ChatModelBase，XHR 直连 LLM API），
 * 避开 AgentScope 自带模型的 openai SDK / ReadableStream 依赖（RN 不支持）。
 */

import { Agent } from '@agentscope-ai/agentscope/agent';
import { EventType } from '@agentscope-ai/agentscope/event';
import type { AgentEvent } from '@agentscope-ai/agentscope/event';
import { createMsg, getTextContent } from '@agentscope-ai/agentscope/message';
import type { Msg } from '@agentscope-ai/agentscope/message';
import type { AiHandler } from '../voice/types';
import { config } from '../../config';
import { RnChatModel } from './RnChatModel';
import { t, getLocale } from '../i18n';
import { isThinkEnabled } from '../thinkConfig';
import { createLocalToolkit } from '../tools';
import { initRemoteMcp } from '../tools/mcpTool';
import { fetchRemoteSkills, skillsToPromptAddon, setSkillGuidePrefix, type RemoteSkill } from '../tools/remoteSkill';

/**
 * 按句末标点断句（。！？.!?），分段送 TTS。
 * 逗号等句中停顿不切——切太碎会产生很多段，段间合成等待导致播报停顿长。
 * 保留标点便于 TTS 自然停顿。返回 [完整句..., 剩余不完整片段]。
 */
function splitSentences(text: string): string[] {
  const parts = text.match(/[^。！？.!?\n]+[。！？.!?\n]?/g);
  return parts?.map(s => s.trim()).filter(Boolean) ?? (text.trim() ? [text.trim()] : []);
}

/** 远程 skill 缓存：refreshMs 内复用，避免每轮对话都拉清单+正文 */
let skillCache: { addon: string; at: number } | null = null;
let skillFetching: Promise<string> | null = null;

/** 后台预热 skill（App 启动时调用，fire-and-forget，不阻塞任何流程） */
export function warmSkillCache(): void {
  const cfg = config.remoteSkills;
  if (!cfg || skillFetching) return;
  setSkillGuidePrefix(t('ai.skillGuide'));
  skillFetching = fetchRemoteSkills(cfg.baseUrl, cfg.apiKey, cfg.retryCount ?? 2)
    .then(skills => {
      const addon = skillsToPromptAddon(skills);
      skillCache = { addon, at: Date.now() };
      return addon;
    })
    .catch(() => '')
    .finally(() => { skillFetching = null; });
}

/** 读取 skill 指引：命中缓存直接用；未就绪最多等 2s，绝不让 skill 卡住对话/TTS */
async function loadSkillAddon(): Promise<string> {
  const cfg = config.remoteSkills;
  if (!cfg) return '';
  const refreshMs = cfg.refreshMs ?? 300000;
  if (skillCache && Date.now() - skillCache.at < refreshMs) return skillCache.addon;
  if (!skillFetching) warmSkillCache();
  if (!skillFetching) return '';
  const timeout = new Promise<string>(r => setTimeout(() => r(''), 2000));
  return Promise.race([skillFetching, timeout]);
}

export function createRnAiHandler(): AiHandler | null {
  const api = config.llm.api;
  if (!api) return null;

  return async (text: string, ctx) => {
    const model = new RnChatModel({
      modelName: api.model,
      api,
      timeoutMs: config.llmTimeoutMs ?? 12000,
      signal: ctx.signal,
    });

    // 用 AgentScope 的 Agent 做编排；本地工具箱（定位+时间）+ 远程 MCP 工具（天气/问数等）。
    // 远程 MCP 异步注册（连接+工具发现+探活重连），连不上不影响本地工具与基本对话。
    const toolkit = createLocalToolkit(config.builtins);
    await initRemoteMcp(toolkit, config.mcp);
    // 远程 skill 指引（购物/问数等场景的操作规则），失败静默不影响对话
    const skillAddon = await loadSkillAddon();
    // maxIters 放大到 6：1 次回答 + 最多 5 轮工具调用/结果回灌。
    const agent = new Agent({
      name: '小熊助手',
      // 明确告诉 LLM 当前语言环境：否则英文模式下 LLM 可能仍用中文/混合回答，
      // 单位/格式也跟着乱。TTS 按 locale 走，回答语言必须一致。
      sysPrompt: (t('ai.systemPrompt') || '你是小熊助手。')
        + (getLocale().startsWith('en')
          ? '\nAlways respond in English. Use English units and number formats.'
          : '\n始终用中文回答。使用中文单位和数字读法。')
        + (skillAddon ? `\n\n${skillAddon}` : ''),
      model,
      toolkit,
      maxIters: 6,
    });

    // 把 history 转成 AgentScope 的 Msg 结构（充分使用其消息抽象）
    const historyMsgs: Msg[] = ctx.history.map(h =>
      createMsg({ name: h.role, role: h.role, content: h.content }),
    );
    const incoming = createMsg({ name: 'user', role: 'user', content: text });

    let full = '';
    let buffer = '';
    const emitSentence = (sentence: string) => {
      const s = sentence.trim();
      if (!s || ctx.signal.aborted) return;
      ctx.emit({
        type: 'llmDelta', sessionId: ctx.sessionId, timestamp: Date.now(), text: s,
      });
      ctx.onSentence?.(s);
    };

    // 用 AgentScope 的 replyStream 事件流驱动按句播报
    const stream = agent.replyStream({ msgs: [...historyMsgs, incoming] });
    while (true) {
      const { value: event, done } = await stream.next();
      if (done) {
        // 返回的是最终 Msg（AsyncGenerator 的 return 值）。
        // 只作兜底：Agent 的最终 Msg 可能只含最后一个 text block（如「。」），
        // 不能用它覆盖 TEXT_BLOCK_DELTA 累积出的完整回复。
        const finalMsg = event as unknown as Msg;
        const finalText = finalMsg ? getTextContent(finalMsg) : null;
        if (!full && finalText) {
          full = finalText;
          emitSentence(finalText);
        }
        break;
      }
      const ev = event as AgentEvent;
      // 思考链（reasoning）：仅「深度思考」开关开启时才 emit 到思考框
      if (ev.type === EventType.THINKING_BLOCK_DELTA && isThinkEnabled()) {
        const delta = (ev as { delta?: string }).delta ?? '';
        if (delta) {
          ctx.emit({
            type: 'llmThinking', sessionId: ctx.sessionId, timestamp: Date.now(), text: delta,
          });
        }
      }
      if (ev.type === EventType.TEXT_BLOCK_DELTA) {
        const delta = (ev as { delta?: string }).delta ?? '';
        full += delta;
        buffer += delta;
        // 按句切分：凑够一句就播，实现边生成边合成
        const sentences = splitSentences(buffer);
        if (sentences.length > 1) {
          for (const s of sentences.slice(0, -1)) emitSentence(s);
          buffer = sentences[sentences.length - 1];
        }
      }
    }
    if (buffer.trim()) emitSentence(buffer);
    return full;
  };
}
