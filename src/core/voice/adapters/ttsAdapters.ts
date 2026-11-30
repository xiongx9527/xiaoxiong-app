/**
 * TTS 适配器（RN 侧）：端侧 sherpa-onnx 流式合成 + 远程 API 直连。
 *
 * 远程 API 用服务自身的 token 鉴权（服务端验证），RN 直连，少一跳 IPC。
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
    // const { createStreamingTTS } = await import('@siteed/sherpa-onnx.rn/tts');
    // const tts = await createStreamingTTS({ modelDir: this.modelDir, modelType: 'vits' });
    // tts.onAudioChunk(pcm => player.writePcmChunk(pcm));
    void text;
  }

  async stop(): Promise<void> {
    this.player?.stopPcmPlayer?.();
    this.player = null;
  }

  get pauseMicWhileSpeaking(): boolean { return true; }
}

/** 远程 TTS：RN 直连，token 由远程 API 验证，音频写临时文件后交给原生播放器 */
export class ApiTts implements ITts {
  private playing = false;
  private readonly onAudio: (uri: string) => Promise<void>;

  constructor(
    private readonly cfg: ApiEndpointConfig,
    onAudio: (uri: string) => Promise<void>,
  ) {
    this.onAudio = onAudio;
  }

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
      const blob = await res.blob();
      await this.onAudio(URL.createObjectURL(blob));
    } finally {
      this.playing = false;
    }
  }

  async stop(): Promise<void> { this.playing = false; }

  get pauseMicWhileSpeaking(): boolean { return true; }
}

/** 系统 TTS（零成本）：仅用于验证闭环 */
export class SystemTts implements ITts {
  async enqueue(_text: string): Promise<void> { /* 由 react-native-voice-activator 的 TTS adapter 实现 */ }
  async stop(): Promise<void> { /* noop */ }
  get pauseMicWhileSpeaking(): boolean { return true; }
}
