/**
 * ASR 适配器：端侧 sherpa-onnx（Whisper / SenseVoice / Zipformer）与 API 两种实现。
 *
 * 端侧：完全离线，Apache-2.0，可商用；模型按需下载。
 * API：只需配置 baseUrl / apiKey / model，业务逻辑不变。
 */

import { resolveModelPath } from '../modelPaths';
import type { IAsr } from '../types';
import type { ApiEndpointConfig } from '../../../config';

export class SherpaAsr implements IAsr {
  private native: { transcribe?: (a: Int16Array) => Promise<string>; feedStreaming?: (p: Int16Array) => string | undefined; reset?: () => void } | null = null;
  private readonly modelDir: string;

  constructor(modelType: string, modelDir?: string) {
    this.modelDir = modelDir ?? resolveModelPath('asr', modelType);
    // 真实实现：
    // const { SherpaOnnx } = await import('@siteed/sherpa-onnx.rn');
    // this.native = await SherpaOnnx.createRecognizer({
    //   modelPath: this.modelDir, modelType, streaming: true, sampleRate: 16000,
    // });
    void this.modelDir;
  }

  async transcribe(audio: Int16Array): Promise<string> {
    return this.native?.transcribe?.(audio) ?? '';
  }
  feedStreaming(pcm: Int16Array): string | undefined {
    return this.native?.feedStreaming?.(pcm);
  }
  reset(): void { this.native?.reset?.(); }
}

/**
 * OpenAI 兼容 ASR API（/audio/transcriptions）。
 * 用 fetch + FormData 上传 WAV；PCM→WAV 的封装由调用方或原生层完成。
 */
export class ApiAsr implements IAsr {
  constructor(private readonly cfg: ApiEndpointConfig) {}

  async transcribe(audio: Int16Array): Promise<string> {
    const wav = pcmToWav(audio, 16000);
    const form = new FormData();
    form.append('file', { uri: wav, name: 'audio.wav', type: 'audio/wav' } as unknown as Blob);
    form.append('model', this.cfg.model);

    const res = await fetch(`${this.cfg.baseUrl.replace(/\/$/, '')}/audio/transcriptions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.cfg.apiKey}`,
        ...this.cfg.headers,
      },
      body: form,
    });
    if (!res.ok) throw new Error(`ASR API ${res.status}: ${await res.text()}`);
    const data = (await res.json()) as { text?: string };
    return data.text ?? '';
  }

  reset(): void { /* 无状态 */ }
}

/** Int16 PCM → WAV（16kHz 单声道），API ASR 通用输入格式 */
function pcmToWav(pcm: Int16Array, sampleRate: number): string {
  // 实际项目可用 base64 data URI 或写入临时文件后把 uri 传给 FormData。
  const header = 44;
  const bytes = pcm.length * 2;
  const buf = new ArrayBuffer(header + bytes);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + bytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, bytes, true);
  let off = 44;
  for (let i = 0; i < pcm.length; i++, off += 2) view.setInt16(off, pcm[i], true);
  const bytesArr = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytesArr.length; i++) bin += String.fromCharCode(bytesArr[i]);
  return `data:audio/wav;base64,${btoa(bin)}`;
}
