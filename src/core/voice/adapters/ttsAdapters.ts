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
      const base = this.cfg.baseUrl.replace(/\/$/, '');
      // baseUrl 已含 /v1（如 .../voice/v1）→ 直接拼 /audio/speech；否则补全
      const url = base.endsWith('/v1')
        ? `${base}/audio/speech`
        : (base.includes('/voice') ? `${base}/v1/audio/speech` : `${base}/voice/v1/audio/speech`);
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          Authorization: `Bearer ${this.cfg.apiKey}`,
          ...this.cfg.headers,
        },
        body: JSON.stringify({
          provider: this.cfg.provider ?? 'builtin',
          model: this.cfg.model,
          input: text,
          voice: this.cfg.voice ?? 'zh-CN-XiaoxiaoNeural',
          response_format: 'wav',
        }),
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

/**
 * 系统 TTS（OS 自带，零成本、不依赖远程 API）：作为主 TTS 故障时的兜底通道。
 * 不看屏幕场景下，这是安抚提示能"听得见"的最后保障。
 * 通过注入 speak/stop 实现（如 react-native-tts），未注入时静默（仅留 UI 文字）。
 */
let systemSpeak: ((text: string) => Promise<void>) | null = null;
let systemStop: (() => Promise<void>) | null = null;

export function setSystemTtsImpl(speak: (text: string) => Promise<void>, stop: () => Promise<void>): void {
  systemSpeak = speak;
  systemStop = stop;
}
export function isSystemTtsReady(): boolean { return !!systemSpeak; }

export class SystemTts implements ITts {
  async enqueue(text: string): Promise<void> {
    if (!systemSpeak) return; // 未注入：静默降级，UI 仍有文字
    await systemSpeak(text);
  }
  async stop(): Promise<void> { await systemStop?.(); }
  get pauseMicWhileSpeaking(): boolean { return true; }
}
