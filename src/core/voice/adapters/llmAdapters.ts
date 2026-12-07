/**
 * LLM 适配器（RN 侧）：OpenAI 兼容的远程 API 直连。
 *
 * 说明：AgentScope TS SDK（@agentscope-ai/agentscope）的 dist/model/index.mjs
 * 直接 import Node 的 `fs`，RN/Hermes 没有该模块，Metro 打包会失败——
 * 因此 RN 侧无法直接使用 AgentScope SDK。本适配器沿用 AgentScope 的 Agent 编排
 * 思路（system prompt + history + 按句播报，见 RnAiHandler），但用 RN 原生 fetch
 * 直连 OpenAI 兼容 API（与 ApiAsr/ApiTts 同策略，token 由远程 API 验证）。
 * 保留 ILlm 接口（generate/abort），供 AiHandler 或未来端侧 Llama 复用。
 */

import type { ILlm } from '../types';
import type { ApiEndpointConfig } from '../../../config';
import { getApiKey } from '../../../config';
import { t } from '../../i18n';

export class ApiLlm implements ILlm {
  private controller: AbortController | null = null;

  constructor(
    private readonly cfg: ApiEndpointConfig,
    private readonly timeoutMs = 30000,
  ) {}

  async generate(
    prompt: string,
    onToken: (token: string) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    return this.generateMessages([{ role: 'user', content: prompt }], onToken, signal);
  }

  /** 完整对话（system + history + user），供 AiHandler 使用 */
  async generateMessages(
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
    onToken: (token: string) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    const base = this.cfg.baseUrl.replace(/\/$/, '');
    const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;

    // RN 0.88 的 fetch 依赖 ReadableStream（Hermes 无），改用原生 XMLHttpRequest
    return await new Promise<string>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.setRequestHeader('Content-Type', 'application/json');
      const authKey = getApiKey(this.cfg.apiKey);
      if (authKey) xhr.setRequestHeader('Authorization', `Bearer ${authKey}`);
      for (const [k, v] of Object.entries(this.cfg.headers ?? {})) xhr.setRequestHeader(k, v);
      xhr.timeout = this.timeoutMs;
      let settled = false;
      const finish = () => { settled = true; this.controller = null; };
      xhr.onload = () => {
        if (settled) return;
        try {
          if (xhr.status < 200 || xhr.status >= 300) { finish(); reject(new Error(`LLM API ${xhr.status}: ${xhr.responseText}`)); return; }
          const data = JSON.parse(xhr.responseText) as { choices?: Array<{ message?: { content?: string }; delta?: { content?: string } }> };
          const full = data.choices?.[0]?.message?.content ?? data.choices?.[0]?.delta?.content ?? '';
          if (!full) { finish(); reject(new Error('LLM returned empty content')); return; }
          onToken(full);
          finish();
          resolve(full);
        } catch (e) { finish(); reject(e); }
      };
      xhr.onerror = () => { if (!settled) { finish(); reject(new Error('LLM 网络错误')); } };
      xhr.ontimeout = () => { if (!settled) { finish(); reject(new Error('LLM timeout')); } };
      // 打断支持
      if (signal) {
        const onAbort = () => { if (!settled) { xhr.abort(); finish(); reject(new Error('Aborted')); } };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }
      // model 不传，沿用服务端全局 LLM 模型（硬编码模型名在 DashScope 下会 model_not_found）
      xhr.send(JSON.stringify({
        messages,
        stream: false,
      }));
    });
  }

  abort(): void {
    this.controller?.abort();
  }
}
