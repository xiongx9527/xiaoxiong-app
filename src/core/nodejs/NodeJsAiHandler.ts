/**
 * AI Handler 的 Node.js 版：把文本/工具交给嵌入式 Node.js 处理，流式 token 经 channel 回传。
 * 若嵌入式 Node.js 不可用，调用方可回退到端侧/API 的默认 Handler。
 */

import type { AiHandler } from '../voice/types';
import { isNodeRuntimeReady, onNodeMessage, sendToNode, type NodeMessage } from './runtime';

let seq = 0;

export function createNodeJsAiHandler(): AiHandler | null {
  if (!isNodeRuntimeReady()) return null;

  return async (text, ctx) => new Promise<string>((resolve, reject) => {
    const id = `req-${++seq}`;
    let full = '';
    const off = onNodeMessage((msg: NodeMessage) => {
      if ('id' in msg && msg.id !== id) return;
      if (msg.type === 'ai.token') {
        full += msg.token;
        ctx.emit({
          type: 'llmDelta', sessionId: ctx.sessionId, timestamp: Date.now(), text: msg.token,
        });
      } else if (msg.type === 'ai.sentence') {
        // 网关已按句切分：立即交给会话层播报（边生成边合成）
        ctx.onSentence?.(msg.text);
      } else if (msg.type === 'ai.done') {
        off();
        resolve(msg.text || full);
      } else if (msg.type === 'ai.error') {
        off();
        reject(new Error(msg.error));
      } else if (msg.type === 'tool.call') {
        // Node.js 侧请求执行工具：结果通过 channel 回传
        ctx.callTool(msg.name, msg.args)
          .then(result => sendToNode({ type: 'tool.result', id, result }))
          .catch(err => sendToNode({ type: 'ai.error', id, error: String(err) }));
      }
    });

    ctx.signal.addEventListener('abort', () => {
      off();
      reject(new DOMException('Aborted', 'AbortError'));
    }, { once: true });

    sendToNode({ type: 'ai.request', id, text, history: ctx.history });
  });
}
