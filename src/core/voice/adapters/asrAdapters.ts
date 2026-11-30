/**
 * ASR 适配器（RN 侧，本地原生推理）。
 * 远程 ASR API 在网关实现（见 gateway/service/apiService），不在客户端。
 */

import { resolveModelPath } from '../modelPaths';
import type { IAsr } from '../types';

export class SherpaAsr implements IAsr {
  private native: {
    transcribe?: (a: Int16Array) => Promise<string>;
    feedStreaming?: (p: Int16Array) => string | undefined;
    reset?: () => void;
  } | null = null;
  private readonly modelDir: string;

  constructor(modelType: string, modelDir?: string) {
    this.modelDir = modelDir ?? resolveModelPath('asr', modelType);
    void this.modelDir;
  }

  async transcribe(audio: Int16Array): Promise<string> {
    if (!this.native) {
      // 真实实现：
      // const { SherpaOnnx } = await import('@siteed/sherpa-onnx.rn');
      // this.native = await SherpaOnnx.createRecognizer({
      //   modelPath: this.modelDir, modelType, streaming: true, sampleRate: 16000,
      // });
    }
    return this.native?.transcribe?.(audio) ?? '';
  }

  feedStreaming(pcm: Int16Array): string | undefined {
    return this.native?.feedStreaming?.(pcm);
  }

  reset(): void { this.native?.reset?.(); }
}
