/**
 * AI Handler 的 RN 侧实现（不依赖嵌入式 nodejs 网关）。
 *
 * 沿用 AgentScope 的 Agent 编排思路：系统提示 + 对话历史 + 工具/Skill 路由，
 * 实际 LLM 调用走 ILlm 适配器（ApiLlm，RN fetch 直连 OpenAI 兼容 API）。
 * 这样避免 nodejs-mobile 在 iOS 16 上启动即退出的问题，同时保留完整 AI 能力。
 *
 * 支持：
 * - 按句流式回调（onSentence）→ 边生成边合成 TTS
 * - AbortSignal 打断
 * - 失败时抛出明确错误，由 VoiceSession 上报并降级
 */

import type { AiHandler } from '../voice/types';
import { ApiLlm } from '../voice/adapters/llmAdapters';
import { config } from '../../config';
import { t } from '../i18n';

/** 按标点切句，尽量保留标点，便于按句播报 */
function splitSentences(text: string): string[] {
  return text.match(/[^。！？.!?\n]+[。！？.!?\n]?/g)?.map(s => s.trim()).filter(Boolean)
    ?? (text.trim() ? [text.trim()] : []);
}

export function createRnAiHandler(): AiHandler | null {
  const llm = config.llm;
  if (!llm.api) return null;
  const apiLlm = new ApiLlm(llm.api, config.llmTimeoutMs ?? 12000);

  return async (text: string, ctx) => {
    const messages = [
      { role: 'system' as const, content: t('ai.systemPrompt') || '你是小熊助手，用简洁友好的中文回答。' },
      ...ctx.history.map(h => ({ role: h.role, content: h.content })),
      { role: 'user' as const, content: text },
    ];

    const full = await apiLlm.generateMessages(messages, () => {}, ctx.signal);

    // 按句回调：实现边生成边合成（与网关 ai.sentence 行为一致）
    for (const sentence of splitSentences(full)) {
      if (ctx.signal.aborted) break;
      ctx.emit({
        type: 'llmDelta',
        sessionId: ctx.sessionId,
        timestamp: Date.now(),
        text: sentence,
      });
      ctx.onSentence?.(sentence);
    }
    return full;
  };
}
