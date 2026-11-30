/**
 * 嵌入式 Node.js 入口：AI 逻辑 / 工具调用 / Skill 编排。
 *
 * 这是真正运行在设备内 Node.js 运行时的代码，不依赖 React Native。
 * 通过 channel 与 RN 侧通信：收到 ai.request → 流式回 ai.token → ai.done。
 *
 * 示例里用简单规则演示；生产环境可在这里：
 * - 调用云端 LLM API（fetch）
 * - 跑本地 GGUF（通过 @ameva/runtime / zedoth）
 * - 注册 Skill 与工具路由
 */

'use strict';

const channel = require('nodejs-mobile-react-native').channel;

const SKILLS = [
  {
    name: 'weather',
    match: (t) => t.includes('天气') || /weather/i.test(t),
    run: async (t) => {
      // 工具调用示例：RN 侧注册的 get_weather 由 tool.call 消息桥接执行
      channel.send({ type: 'tool.call', id: t, name: 'get_weather', args: { city: '北京' } });
      return null; // 结果由 tool.result 回来后继续生成
    },
  },
  {
    name: 'greeting',
    match: (t) => /你好|hi|hello/i.test(t),
    run: async () => '你好，我是小熊，有什么可以帮你？',
  },
];

function splitTokens(text) {
  // 模拟流式输出：按标点/字符切片，真实场景应按 LLM SSE 增量推送
  const chunks = text.match(/[^。！？.!?]+[。！？.!?]?/g) || [text];
  return chunks;
}

async function handleRequest(text, id) {
  for (const skill of SKILLS) {
    if (skill.match(text)) {
      const reply = await skill.run(text);
      if (reply) {
        for (const token of splitTokens(reply)) {
          channel.send({ type: 'ai.token', id, token });
        }
        channel.send({ type: 'ai.done', id, text: reply });
        return;
      }
    }
  }

  // 兜底：回显 + 提示可接入真实 LLM。生产实现替换为 fetch('/chat/completions') 流式解析。
  const reply = `我收到：${text}（Node.js 编排层，可在此接入 LLM/工具/Skill）`;
  for (const token of splitTokens(reply)) {
    channel.send({ type: 'ai.token', id, token });
  }
  channel.send({ type: 'ai.done', id, text: reply });
}

channel.addListener('message', (msg) => {
  if (!msg || msg.type !== 'ai.request') return;
  handleRequest(String(msg.text || ''), msg.id).catch((err) => {
    channel.send({ type: 'ai.error', id: msg.id, error: String(err) });
  });
});

channel.send({ type: 'ai.done', id: 'boot', text: 'nodejs runtime ready' });
