/**
 * AI 编排 service（Node.js 网关侧）：Skill 路由 → 工具调用 → 流式回复。
 * 生产环境可在此接入 AgentScope / 云端 LLM / 本地 GGUF。
 */

'use strict';

function splitTokens(text) {
  // 模拟流式：按标点切片；真实场景替换为 LLM SSE 增量
  return text.match(/[^。！？.!?]+[。！？.!?]?/g) || [text];
}

function createAiService({ skills, channel }) {
  async function handleRequest(text, id) {
    for (const skill of skills) {
      if (!skill.match(text)) continue;
      const reply = await skill.run(text, id);
      if (reply) {
        for (const token of splitTokens(reply)) {
          channel.send({ type: 'ai.token', id, token });
        }
        channel.send({ type: 'ai.done', id, text: reply });
        return;
      }
    }

    // 兜底：回显；生产实现替换为 fetch('/chat/completions') 流式解析
    const reply = `我收到：${text}（Node.js 网关，可在此接入 LLM/工具/Skill）`;
    for (const token of splitTokens(reply)) {
      channel.send({ type: 'ai.token', id, token });
    }
    channel.send({ type: 'ai.done', id, text: reply });
  }

  return { handleRequest };
}

module.exports = { createAiService };
