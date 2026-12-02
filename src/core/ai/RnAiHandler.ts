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
import { t } from '../i18n';
import { isThinkEnabled } from '../thinkConfig';

/**
 * 按句末标点断句（。！？.!?），分段送 TTS。
 * 逗号等句中停顿不切——切太碎会产生很多段，段间合成等待导致播报停顿长。
 * 保留标点便于 TTS 自然停顿。返回 [完整句..., 剩余不完整片段]。
 */
function splitSentences(text: string): string[] {
  const parts = text.match(/[^。！？.!?\n]+[。！？.!?\n]?/g);
  return parts?.map(s => s.trim()).filter(Boolean) ?? (text.trim() ? [text.trim()] : []);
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

    // 用 AgentScope 的 Agent 做编排；工具在 RN 侧不开放（无 shell/文件）
    const agent = new Agent({
      name: '小熊助手',
      sysPrompt: t('ai.systemPrompt') || '你是小熊助手，用简洁友好的中文回答。',
      model,
      maxIters: 1, // 语音助手单轮：不做多轮工具循环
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
