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
import { getApiKey } from '../../config';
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
  /** reasoning 模型要求多轮回传上一轮 reasoning_content；AgentScope history 不带 thinking block，这里自行缓存 */
  private lastReasoning = '';

  constructor({ modelName, api, timeoutMs = 30000, signal }: RnChatModelOptions) {
    super({ modelName, stream: true, maxRetries: 0 });
    this.api = api;
    this.timeoutMs = timeoutMs;
    this.signal = signal;
  }

  /** AgentScope 工具 schema 已是 OpenAI 格式（{type:'function', function:{...}}），直接透传给 LLM。 */
  _formatToolSchemas(tools: unknown): unknown[] { return (tools ?? []) as unknown[]; }
  /** 工具选择策略直接透传（'auto' | 'none' | 'required' | 工具名），LLM 兼容 OpenAI 格式。 */
  _formatToolChoice(toolChoice?: unknown): unknown { return toolChoice; }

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
    // 把 AgentScope Msg 的 content blocks 转成 OpenAI 消息格式（参照 AgentScope OpenAIChatFormatter）：
    // text → content、tool_call → tool_calls、tool_result → 独立的 role:tool 消息。
    // 不用 getTextContent（会丢 tool 消息的 id/name/output）。
    const messages: Array<Record<string, unknown>> = [];
    for (const m of msgs) {
      const blocks = (m.content ?? []) as unknown as Array<Record<string, unknown>>;
      const toolCalls: Array<Record<string, unknown>> = [];
      let text = '';
      let reasoning = '';
      const toolResults: Array<Record<string, unknown>> = [];
      for (const b of blocks) {
        if (b.type === 'text') text += String(b.text ?? '');
        else if (b.type === 'thinking') reasoning += String((b as { thinking?: string }).thinking ?? '');
        else if (b.type === 'tool_call') {
          toolCalls.push({
            id: b.id, type: 'function',
            function: { name: b.name, arguments: typeof b.input === 'string' ? b.input : JSON.stringify(b.input ?? {}) },
          });
        } else if (b.type === 'tool_result') {
          const out = b.output;
          toolResults.push({
            role: 'tool', tool_call_id: b.id, name: b.name,
            content: typeof out === 'string' ? out : JSON.stringify(out ?? ''),
          });
        }
      }
      if (text || toolCalls.length || reasoning) {
        // reasoning 模型（deepseek-flash 等）要求多轮对话回传上一轮 reasoning_content，
        // 否则上游报 400「reasoning_content in thinking mode must be passed back」。
        messages.push({
          role: m.role,
          ...(text ? { content: text } : { content: '' }),
          ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
          ...(reasoning ? { reasoning_content: reasoning } : {}),
        });
      }
      messages.push(...toolResults);
    }
    // AgentScope history 不含 thinking block，无法从 msgs 取上一轮 reasoning_content。
    // 用实例缓存补注入到最后一条 assistant 消息（reasoning 模型多轮必需，否则 400）。
    if (this.lastReasoning) {
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'assistant') {
          messages[i].reasoning_content = this.lastReasoning;
          break;
        }
      }
    }
    this.lastReasoning = ''; // 注入后清零，本轮消费的 reasoning 重新累积供下一轮
    // 工具 schema：AgentScope 通过 options.tools 传入（_formatToolSchemas 已格式化为 OpenAI 格式）
    const tools = (options as { tools?: unknown }).tools;

    const base = this.api.baseUrl.replace(/\/$/, '');
    const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
    const createdAt = new Date().toISOString();
    const signal = this.signal;
    const queue = new AsyncQueue<ChatResponse>();

    let full = '';           // 累积正文（generator 的 return 值）
    let lineBuffer = '';     // SSE 行缓冲（跨 progress 的不完整行）
    let processedLen = 0;    // 已处理的 responseText 长度
    let settled = false;
    // 工具调用分片累积：OpenAI 流式 tool_calls 按 index 分片返回（id/name 在首片，arguments 分散多片）
    const accToolCalls = new Map<number, { id: string; name: string; args: string }>();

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
            choices?: Array<{ delta?: {
              content?: string; reasoning_content?: string;
              tool_calls?: Array<{ index: number; id?: string; type?: string; function?: { name?: string; arguments?: string } }>;
            } }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number };
          };
          const delta = d.choices?.[0]?.delta;
          if (d.usage) {
            this.lastUsage = {
              type: 'chat_usage', inputTokens: d.usage.prompt_tokens ?? 0,
              outputTokens: d.usage.completion_tokens ?? 0, time: 0,
            };
          }
          // 工具调用分片：按 index 累积 id/name/arguments（arguments 是 JSON 字符串，跨多片）
          if (delta?.tool_calls) {
            for (const tc of delta.tool_calls) {
              const i = tc.index ?? 0;
              const acc = accToolCalls.get(i) ?? { id: '', name: '', args: '' };
              if (tc.id) acc.id = tc.id;
              if (tc.function?.name) acc.name = tc.function.name;
              if (tc.function?.arguments) acc.args += tc.function.arguments;
              accToolCalls.set(i, acc);
            }
          }
          const reasoning = delta?.reasoning_content;
          const content = delta?.content;
          if (reasoning) {
            this.lastReasoning += reasoning; // 累积本轮 reasoning，供下一轮 tool call 回传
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
    const authKey = getApiKey(this.api.apiKey);
    if (authKey) xhr.setRequestHeader('Authorization', `Bearer ${authKey}`);
    for (const [k, v] of Object.entries(this.api.headers ?? {})) xhr.setRequestHeader(k, v);
    xhr.timeout = this.timeoutMs;
    xhr.onprogress = consume;
    xhr.onload = () => {
      if (settled) return;
      if (xhr.status < 200 || xhr.status >= 300) {
        console.error('[Z1] status=', xhr.status, 'body=', (xhr.responseText || '').slice(0, 350).replace(/\n/g, '\\n'));
        settled = true; queue.close(new Error(`LLM API ${xhr.status}`)); return;
      }
      consume(); // 处理最后一批
      settled = true;
      queue.close();
    };
    // 超时/abort 时抢救剩余数据：responseText 里已收到但未解析的部分 + lineBuffer 残留半行
    const rescue = () => {
      try { consume(); } catch { /* ignore */ }
      const tail = lineBuffer.trim();
      lineBuffer = '';
      if (tail.startsWith('data:')) {
        const payload = tail.slice(5).trim();
        if (payload && payload !== '[DONE]') {
          try {
            const d = JSON.parse(payload) as { choices?: Array<{ delta?: { content?: string } }> };
            const content = d.choices?.[0]?.delta?.content;
            if (content) {
              full += content;
              queue.push({ type: 'chat', id: `rn-rescue-${Date.now()}`, createdAt,
                content: [{ type: 'text', text: content, id: `blk-${Date.now()}`, created_at: createdAt }], usage: this.lastUsage });
            }
          } catch { /* 忽略非法半行 */ }
        }
      }
    };
    xhr.onerror = () => { if (!settled) { rescue(); settled = true; queue.close(new Error('LLM 网络错误')); } };
    xhr.ontimeout = () => { if (!settled) { rescue(); settled = true; queue.close(new Error('LLM timeout')); } };
    if (signal) {
      const onAbort = () => {
        if (!settled) {
          rescue(); // 先抢救 xhr 里已有的数据，再 abort
          settled = true;
          try { xhr.abort(); } catch { /* ignore */ }
          // 必须用 AbortError：withRetry 靠 name 判断是否跳过重试，否则超时后底层静默重试 2 次（每次 45s），用户干等 2 分钟
          const e = new Error('Aborted');
          e.name = 'AbortError';
          queue.close(e);
        }
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    // model 不传，沿用服务端全局 LLM 模型（硬编码模型名在 DashScope 下会 model_not_found）
    void modelName;
    // signal 已 aborted 时 onAbort 已 close queue 并 abort xhr，绝不能再 send——
    // 否则 RN 抛「Request has not been opened」，被当成普通失败播「想不出来」。
    if (!settled) {
      xhr.send(JSON.stringify({
        messages,
        stream: true, // 真流式 SSE
        ...(tools ? { tools } : {}), // 工具 schema（AgentScope 传入，OpenAI 格式）
        ...(isThinkEnabled() ? { think: true } : {}),
      }));
    }

    // 边收边 yield；generator 的 return 值是累积的完整正文
    const modelRef = this;
    const gen = async function* (): AsyncGenerator<ChatResponse, ChatResponse> {
      let last: ChatResponse | undefined;
      for await (const chunk of queue) {
        last = chunk;
        yield chunk;
      }
      // 工具调用：SSE 收齐后把累积的 tool_calls 作为完整 block yield 给 Agent，
      // Agent 据此执行工具并把 tool_result 追加进 messages 再调本模型（多轮）。
      const toolCallBlocks = Array.from(accToolCalls.values()).map(tc => ({
        type: 'tool_call', id: tc.id, name: tc.name,
        input: tc.args || '{}', state: 'pending', created_at: createdAt,
      }));
      if (toolCallBlocks.length) {
        // 直接 yield（queue 已 close）：Agent 收到 tool_call block 才会执行工具。
        yield {
          type: 'chat', id: `rn-tool-${Date.now()}`, createdAt,
          content: toolCallBlocks as never,
          usage: modelRef.lastUsage,
        } as ChatResponse;
      }
      // return 一个含完整正文的 ChatResponse（Agent 用它作为 completedResponse）
      const finalResp: ChatResponse = {
        type: 'chat', id: `rn-final-${Date.now()}`, createdAt,
        content: [
          ...(full ? [{ type: 'text', text: full, id: `final-${Date.now()}`, created_at: createdAt }] : []),
          ...(toolCallBlocks as never[]),
        ] as never,
        usage: modelRef.lastUsage,
      };
      return finalResp;
    };
    return gen();
  }
}
