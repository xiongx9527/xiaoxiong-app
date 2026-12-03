/**
 * AgentScope 的 ChatModelBase 在 RN 侧的实现。
 *
 * 充分使用 AgentScope：继承它的 ChatModelBase，让真正的 Agent 类（@agentscope-ai/agentscope/agent）
 * 做 Agent 编排（system prompt + 多轮 context + 工具/技能 + 事件流）。
 *
 * 底层调用不用 AgentScope 自带模型（依赖 openai/ollama SDK 与 ReadableStream，RN 不支持），
 * 而用 RN 原生 XHR 直连 OpenAI 兼容 LLM API，拿到完整文本后切成 chunk 分批 yield，
 * 让 Agent 产出 TEXT_BLOCK_DELTA 事件，实现按句播报。
 */

import { ChatModelBase } from '@agentscope-ai/agentscope/model';
import type { ChatResponse, ChatUsage } from '@agentscope-ai/agentscope/model';
import { getTextContent } from '@agentscope-ai/agentscope/message';
import type { Msg } from '@agentscope-ai/agentscope/message';
import type { ApiEndpointConfig } from '../../config';
import { t } from '../i18n';
import { isThinkEnabled } from '../thinkConfig';

/** 把一段文本切成 n 段（按字符），用于模拟流式 chunk */
function chunkText(text: string, chunkSize = 8): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += chunkSize) out.push(text.slice(i, i + chunkSize));
  return out.length ? out : [''];
}

/** 异步队列：SSE 回调 push，AsyncGenerator 侧 async 迭代消费 */
class AsyncQueue<T> {
  private items: T[] = [];
  private waiting: ((r: IteratorResult<T>) => void) | null = null;
  private done = false;
  private error: Error | null = null;

  push(v: T): void {
    if (this.waiting) { const w = this.waiting; this.waiting = null; w({ value: v, done: false }); }
    else this.items.push(v);
  }
  close(err?: Error): void {
    this.done = true;
    this.error = err ?? null;
    if (this.waiting) { const w = this.waiting; this.waiting = null; w({ value: undefined as never, done: true }); }
  }
  [Symbol.asyncIterator](): AsyncIterableIterator<T> { return this; }
  next(): Promise<IteratorResult<T>> {
    if (this.items.length) return Promise.resolve({ value: this.items.shift() as T, done: false });
    if (this.done) {
      if (this.error) { const e = this.error; this.error = null; return Promise.reject(e); }
      return Promise.resolve({ value: undefined as never, done: true });
    }
    return new Promise(resolve => { this.waiting = resolve; });
  }
}

export interface RnChatModelOptions {
  modelName: string;
  api: ApiEndpointConfig;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export class RnChatModel extends ChatModelBase {
  private readonly api: ApiEndpointConfig;
  private readonly timeoutMs: number;
  private readonly signal?: AbortSignal;
  private lastUsage?: ChatUsage;

  constructor({ modelName, api, timeoutMs = 12000, signal }: RnChatModelOptions) {
    super({ modelName, stream: true, maxRetries: 0 });
    this.api = api;
    this.timeoutMs = timeoutMs;
    this.signal = signal;
  }

  /** AgentScope 工具调用在 RN 侧不开放（无本地 shell/文件工具） */
  _formatToolSchemas(_tools: unknown): unknown[] { return []; }
  _formatToolChoice(_toolChoice?: unknown): unknown { return undefined; }

  /**
   * 调 OpenAI 兼容 /chat/completions，真流式 SSE（XHR onprogress 增量解析 data: 行）。
   * 边收边 yield ChatResponse：reasoning_content → thinking block，content → text block。
   * Agent 把每个 block 转成 THINKING_BLOCK_DELTA / TEXT_BLOCK_DELTA 事件，
   * RnAiHandler 按标点断句 → onSentence → tts.enqueue 分段合成。
   */
  protected async _callAPI(
    modelName: string,
    options: { messages: unknown; [key: string]: unknown },
  ): Promise<ChatResponse | AsyncGenerator<ChatResponse, ChatResponse>> {
    const msgs = (options.messages ?? []) as Msg[];
    const messages = msgs.map(m => ({ role: m.role, content: getTextContent(m) ?? '' }));

    const base = this.api.baseUrl.replace(/\/$/, '');
    const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
    const createdAt = new Date().toISOString();
    const signal = this.signal;
    const queue = new AsyncQueue<ChatResponse>();

    let full = '';           // 累积正文（generator 的 return 值）
    let lineBuffer = '';     // SSE 行缓冲（跨 progress 的不完整行）
    let processedLen = 0;    // 已处理的 responseText 长度
    let settled = false;

    // 解析增量 SSE 文本
    const consume = () => {
      const text = xhr.responseText || '';
      if (text.length <= processedLen) return;
      lineBuffer += text.slice(processedLen);
      processedLen = text.length;
      let idx: number;
      while ((idx = lineBuffer.indexOf('\n')) >= 0) {
        const line = lineBuffer.slice(0, idx).trim();
        lineBuffer = lineBuffer.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') continue;
        try {
          const d = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string; reasoning_content?: string } }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number };
          };
          const delta = d.choices?.[0]?.delta;
          if (d.usage) {
            this.lastUsage = {
              type: 'chat_usage', inputTokens: d.usage.prompt_tokens ?? 0,
              outputTokens: d.usage.completion_tokens ?? 0, time: 0,
            };
          }
          const reasoning = delta?.reasoning_content;
          const content = delta?.content;
          if (reasoning) {
            queue.push({
              type: 'chat', id: `rn-think-${Date.now()}`, createdAt,
              content: [{ type: 'thinking', thinking: reasoning, id: `think-${Date.now()}`, created_at: createdAt }],
              usage: this.lastUsage,
            });
          }
          if (content) {
            full += content;
            queue.push({
              type: 'chat', id: `rn-${Date.now()}`, createdAt,
              content: [{ type: 'text', text: content, id: `blk-${Date.now()}`, created_at: createdAt }],
              usage: this.lastUsage,
            });
          }
        } catch { /* 忽略非法 SSE 行 */ }
      }
    };

    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.setRequestHeader('Authorization', `Bearer ${this.api.apiKey}`);
    for (const [k, v] of Object.entries(this.api.headers ?? {})) xhr.setRequestHeader(k, v);
    xhr.timeout = this.timeoutMs;
    xhr.onprogress = consume;
    xhr.onload = () => {
      if (settled) return;
      if (xhr.status < 200 || xhr.status >= 300) {
        settled = true; queue.close(new Error(`LLM API ${xhr.status}`)); return;
      }
      consume(); // 处理最后一批
      settled = true;
      queue.close();
    };
    xhr.onerror = () => { if (!settled) { settled = true; queue.close(new Error('LLM 网络错误')); } };
    xhr.ontimeout = () => { if (!settled) { settled = true; queue.close(new Error(t('error.llmTimeout'))); } };
    if (signal) {
      const onAbort = () => { if (!settled) { settled = true; xhr.abort(); queue.close(new Error('Aborted')); } };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    // model 不传，沿用服务端全局 LLM 模型（硬编码模型名在 DashScope 下会 model_not_found）
    void modelName;
    xhr.send(JSON.stringify({
      messages,
      stream: true, // 真流式 SSE
      ...(isThinkEnabled() ? { think: true } : {}),
    }));

    // 边收边 yield；generator 的 return 值是累积的完整正文
    const modelRef = this;
    const gen = async function* (): AsyncGenerator<ChatResponse, ChatResponse> {
      let last: ChatResponse | undefined;
      for await (const chunk of queue) {
        last = chunk;
        yield chunk;
      }
      if (!full) throw new Error(t('error.llmEmpty'));
      // return 一个含完整正文的 ChatResponse（Agent 用它作为 completedResponse）
      const finalResp: ChatResponse = {
        type: 'chat', id: `rn-final-${Date.now()}`, createdAt,
        content: [{ type: 'text', text: full, id: `final-${Date.now()}`, created_at: createdAt }],
        usage: modelRef.lastUsage,
      };
      return finalResp;
    };
    return gen();
  }
}
