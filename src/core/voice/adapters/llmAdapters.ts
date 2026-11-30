/**
 * LLM 适配器：端侧 llama.rn（GGUF）与 OpenAI 兼容 API 两种实现。
 *
 * 端侧：iOS Metal / Android CPU+OpenCL；RAM≤4GB 时 n_gpu_layers 必须设 0。
 * API：可接入任意 OpenAI 兼容服务，支持 function/tool calling（见 ai/tools.ts）。
 */

import { resolveModelPath } from '../modelPaths';
import type { ILlm } from '../types';
import type { ApiEndpointConfig } from '../../../config';

export class LlamaRnLlm implements ILlm {
  private native: { completion?: (o: unknown) => Promise<{ content?: string }>; abort?: () => void } | null = null;
  private readonly modelFile: string;
  private readonly nCtx: number;
  private readonly nGpuLayers: number;

  constructor(opts: { modelFile?: string; nCtx?: number; nGpuLayers?: number } = {}) {
    this.modelFile = opts.modelFile ?? resolveModelPath('llm');
    this.nCtx = opts.nCtx ?? 2048;
    // Android 保守起步：≤4GB RAM 设备必须保持 0，否则 Metal/OpenCL 缓冲区分配会崩溃。
    this.nGpuLayers = opts.nGpuLayers ?? 0;
    // 真实实现：
    // const { initLlama } = await import('llama.rn');
    // this.native = await initLlama({ model: this.modelFile, n_ctx: this.nCtx, n_gpu_layers: this.nGpuLayers });
    void this.modelFile;
  }

  async generate(prompt: string, onToken: (t: string) => void): Promise<string> {
    let full = '';
    // 真实实现：
    // const res = await this.native!.completion({
    //   prompt, n_predict: 256, stop: ['</s>', '<|eot_id|>'],
    //   onToken: ({ token }) => { full += token; onToken(token); },
    // });
    void prompt; void onToken; void full;
    return full;
  }

  abort(): void { this.native?.abort?.(); }
}

/** OpenAI 兼容 /chat/completions，stream:true，按 delta 回调 */
export class ApiLlm implements ILlm {
  private controller: AbortController | null = null;

  constructor(private readonly cfg: ApiEndpointConfig) {}

  async generate(prompt: string, onToken: (t: string) => void, signal?: AbortSignal): Promise<string> {
    this.controller = new AbortController();
    signal?.addEventListener('abort', () => this.controller?.abort(), { once: true });

    const res = await fetch(`${this.cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${this.cfg.apiKey}`,
        ...this.cfg.headers,
      },
      body: JSON.stringify({
        model: this.cfg.model,
        stream: true,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: this.controller.signal,
    });
    if (!res.ok || !res.body) throw new Error(`LLM API ${res.status}: ${await res.text()}`);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let full = '';
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') continue;
        try {
          const json = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string } }>;
          };
          const token = json.choices?.[0]?.delta?.content ?? '';
          if (token) { full += token; onToken(token); }
        } catch { /* 忽略不完整 chunk */ }
      }
    }
    return full;
  }

  abort(): void { this.controller?.abort(); }
}
