/**
 * ASR 适配器（RN 侧）：本地 sherpa-onnx 推理 + 远程 API 直连。
 *
 * 远程 API 用服务自身的 token 鉴权（服务端验证），RN 直连即可，无需经网关代理：
 * 少一跳 IPC、延迟更低；token 不是网关密钥，安全由远程 API 的 token 机制保证。
 */

import { resolveModelPath } from '../modelPaths';
import type { IAsr } from '../types';
import type { ApiEndpointConfig } from '../../../config';
import { getApiKey } from '../../../config';
import { Paths, File } from 'expo-file-system';
import { writeAsStringAsync, EncodingType } from 'expo-file-system/legacy';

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
      // this.native = await SherpaOnnx.createRecognizer({ modelPath, streaming: true, sampleRate: 16000 });
    }
    return this.native?.transcribe?.(audio) ?? '';
  }

  feedStreaming(pcm: Int16Array): string | undefined {
    return this.native?.feedStreaming?.(pcm);
  }

  reset(): void { this.native?.reset?.(); }
}

/** 远程 ASR：RN 直连，token 由远程 API 验证 */
export class ApiAsr implements IAsr {
  constructor(private readonly cfg: ApiEndpointConfig) {}

  async transcribe(audio: Int16Array): Promise<string> {
    // 写成临时 WAV 文件，RN FormData 用 { uri, type, name } 上传（直接传字符串会报 ReadableStream 错误）
    const fileName = `asr-${Date.now()}.wav`;
    const f = new File(Paths.cache, fileName);
    // 用 legacy writeAsStringAsync + base64 编码（Hermes 无 WritableStream）
    await writeAsStringAsync(f.uri, pcmToWavBase64(audio, 16000), { encoding: EncodingType.Base64 });

    // 用 RN 原生 XMLHttpRequest 上传：fetch+FormData 在 RN 0.88 依赖 ReadableStream（Hermes 无）
    const url = `${this.cfg.baseUrl.replace(/\/$/, '')}/audio/transcriptions`;
    try {
      return await new Promise<string>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', url);
        const authKey = getApiKey(this.cfg.apiKey);
        if (authKey) xhr.setRequestHeader('Authorization', `Bearer ${authKey}`);
        for (const [k, v] of Object.entries(this.cfg.headers ?? {})) xhr.setRequestHeader(k, v);
        xhr.onload = () => {
          try {
            if (xhr.status < 200 || xhr.status >= 300) { reject(new Error(`ASR API ${xhr.status}: ${xhr.responseText}`)); return; }
            const data = JSON.parse(xhr.responseText) as { text?: string };
            resolve(data.text ?? '');
          } catch (e) { reject(e); }
        };
        xhr.onerror = () => reject(new Error('ASR 网络错误'));
        const form = new FormData();
        form.append('file', { uri: f.uri, type: 'audio/wav', name: fileName } as unknown as Blob);
        // model 不传，沿用服务端全局 STT_PROVIDER / STT_UPSTREAM_MODEL
        xhr.send(form);
      });
    } finally {
      // 成功/失败都删临时文件：失败路径不删会长期残留
      try { f.delete(); } catch { /* ignore */ }
    }
  }

  reset(): void { /* 无状态 */ }
}

/** Int16 PCM → WAV（16kHz 单声道）base64 */
function pcmToWavBase64(pcm: Int16Array, sampleRate: number): string {
  const header = 44;
  const bytes = pcm.length * 2;
  const buf = new ArrayBuffer(header + bytes);
  const view = new DataView(buf);
  const str = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  str(0, 'RIFF'); view.setUint32(4, 36 + bytes, true);
  str(8, 'WAVE'); str(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  str(36, 'data'); view.setUint32(40, bytes, true);
  let off = 44;
  for (let i = 0; i < pcm.length; i++, off += 2) view.setInt16(off, pcm[i], true);
  const u8 = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bin.length; i += 3) {
    const a = bin.charCodeAt(i);
    const b = i + 1 < bin.length ? bin.charCodeAt(i + 1) : 0;
    const c = i + 2 < bin.length ? bin.charCodeAt(i + 2) : 0;
    const n = (a << 16) | (b << 8) | c;
    out += chars[(n >> 18) & 63] + chars[(n >> 12) & 63]
      + (i + 1 < bin.length ? chars[(n >> 6) & 63] : '=')
      + (i + 2 < bin.length ? chars[n & 63] : '=');
  }
  return out;
}
