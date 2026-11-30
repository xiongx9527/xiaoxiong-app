/**
 * TTS 适配器：端侧 sherpa-onnx（VITS/Kokoro/Matcha）与 API 两种实现。
 *
 * 端侧流式 TTS 提供 startPcmPlayer/writePcmChunk/stopPcmPlayer，边合成边播放，
 * 因此 LLM 按句切分后即可送入队列，无需等整段回复合成完毕。
 */

import { resolveModelPath } from '../modelPaths';
import type { ITts } from '../types';
import type { ApiEndpointConfig } from '../../../config';

export class SherpaTts implements ITts {
  private player: { writePcmChunk?: (p: Int16Array) => void; stopPcmPlayer?: () => void } | null = null;
  private readonly modelDir: string;

  constructor(modelType: string, modelDir?: string) {
    this.modelDir = modelDir ?? resolveModelPath('tts', modelType);
    void this.modelDir;
  }

  async enqueue(text: string): Promise<void> {
    // 真实实现：
    // const { createStreamingTTS } = await import('react-native-sherpa-onnx/tts');
    // const tts = await createStreamingTTS({ modelDir: this.modelDir, modelType: 'vits' });
    // tts.onAudioChunk((pcm) => player.writePcmChunk(pcm));
    void text;
  }

  async stop(): Promise<void> {
    this.player?.stopPcmPlayer?.();
    this.player = null;
  }

  get pauseMicWhileSpeaking(): boolean { return true; }
}

/** OpenAI 兼容 /audio/speech，返回音频二进制交由原生播放器播放 */
export class ApiTts implements ITts {
  private playing = false;

  constructor(private readonly cfg: ApiEndpointConfig) {}

  async enqueue(text: string): Promise<void> {
    this.playing = true;
    try {
      const res = await fetch(`${this.cfg.baseUrl.replace(/\/$/, '')}/audio/speech`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          Authorization: `Bearer ${this.cfg.apiKey}`,
          ...this.cfg.headers,
        },
        body: JSON.stringify({ model: this.cfg.model, input: text, voice: 'alloy' }),
      });
      if (!res.ok) throw new Error(`TTS API ${res.status}: ${await res.text()}`);
      // 真实项目：把 arrayBuffer 写入临时文件，调用原生播放器播放；这里仅保留接口。
      await res.arrayBuffer();
    } finally {
      this.playing = false;
    }
  }

  async stop(): Promise<void> { this.playing = false; }

  get pauseMicWhileSpeaking(): boolean { return true; }
}

/** 系统 TTS（零成本）：仅用于验证闭环，不支持流式与音色控制 */
export class SystemTts implements ITts {
  async enqueue(_text: string): Promise<void> { /* 由 react-native-voice-activator 的 TTS adapter 实现 */ }
  async stop(): Promise<void> { /* noop */ }
  get pauseMicWhileSpeaking(): boolean { return true; }
}
