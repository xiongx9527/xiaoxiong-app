/**
 * 远程 API service（网关侧）：所有 ASR / LLM / TTS 的云端调用都在这里。
 *
 * 边界：RN 只做原生推理(KWS/VAD)与音频 I/O；远程 API 属于业务/编排层，
 * 必须走 nodejs-mobile 网关，避免密钥下发给客户端、统一鉴权/限流/审计。
 *
 * LLM 远程调用由 AgentScope OpenAIChatModel 承担（见 aiService）；
 * 这里提供 ASR / TTS 的远程 API 封装。
 */

'use strict';

const { t } = require('../i18n');

function createApiService({ channel }) {
  /** 远程 ASR：接收 RN 采集的 PCM（base64），调 OpenAI 兼容 /audio/transcriptions */
  async function asrTranscribe(pcmBase64, cfg) {
    if (!cfg?.baseUrl) throw new Error(t('api.noUrl'));
    // 实际项目：把 base64 PCM 封装成 WAV Blob 后上传；此处保留接口形状
    const res = await fetch(`${cfg.baseUrl.replace(/\/$/, '')}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({ audio: pcmBase64, model: cfg.model }),
    });
    if (!res.ok) throw new Error(t('api.asrFailed'));
    const data = await res.json();
    return data.text ?? '';
  }

  /**
   * 远程 TTS：合成音频，返回可播放的 URL 或本地文件路径（不把音频二进制塞进 IPC）。
   *
   * 原因：channel 消息需序列化+跨线程拷贝，长音频 base64 会造成消息体积大、延迟高、
   * 内存峰值高，低端 Android 有 OOM 风险。音频数据走 HTTP/文件，IPC 只传短路径。
   */
  async function ttsSynthesize(text, cfg) {
    if (!cfg?.baseUrl) throw new Error(t('api.noUrl'));
    const res = await fetch(`${cfg.baseUrl.replace(/\/$/, '')}/audio/speech`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({ model: cfg.model, input: text, voice: cfg.voice ?? 'alloy' }),
    });
    if (!res.ok) throw new Error(t('api.ttsFailed'));
    // 方案 A：服务端返回音频 URL（如 { url }）→ 直接把 URL 给 RN 播放
    const ctype = res.headers.get('content-type') ?? '';
    if (ctype.includes('application/json')) {
      const data = await res.json();
      if (data.url) return { kind: 'url', value: data.url };
    }
    // 方案 B：返回二进制 + 有共享目录 → 落盘，只把路径给 RN
    if (cfg.sharedDir) {
      const fs = require('fs');
      const path = require('path');
      const file = path.join(cfg.sharedDir, `tts-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.mp3`);
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      return { kind: 'file', value: file };
    }
    // 兜底：无 URL 也无共享目录，才返回 base64（仅短音频，调用方需注意体积）
    return { kind: 'base64', value: Buffer.from(await res.arrayBuffer()).toString('base64') };
  }

  return { asrTranscribe, ttsSynthesize };
}

module.exports = { createApiService };
