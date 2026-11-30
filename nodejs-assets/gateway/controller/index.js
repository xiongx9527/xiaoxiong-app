/**
 * 通信层 Controller（网关侧）：统一处理 RN ↔ Node.js 的 IPC 消息。
 * 只做协议解析/路由/错误封装；业务逻辑在 service。
 *
 * RN 侧负责 KWS/VAD/ASR/TTS 原生推理，把识别文本经 ai.request 发给网关；
 * 网关用 AgentScope(MCP/工具/Skill) 生成回复，经 ai.token/ai.done 流式回传。
 */

'use strict';

const i18n = require('../i18n');

function createController({ channel, services }) {
  const { aiService, mcpService, skillRouter, dbService, apiService } = services;
  const aborts = new Map();

  const routes = {
    'ai.request': async (msg) => {
      const id = msg.id;
      const abort = { aborted: false };
      aborts.set(id, abort);
      const full = await aiService.reply(
        String(msg.text || ''),
        (token) => channel.send({ type: 'ai.token', id, token }),
        abort,
        // 按句回调：RN 收到即调原生 TTS 合成播放，实现"边生成边合成/播报"
        (sentence) => channel.send({ type: 'ai.sentence', id, text: sentence }),
      );
      aborts.delete(id);
      channel.send({ type: 'ai.done', id, text: full });
    },
    'ai.abort': (msg) => {
      const a = aborts.get(msg.id);
      if (a) a.aborted = true;
    },
    'mcp.configure': (msg) => mcpService.connect(msg.config ?? {}),
    'app.locale': (msg) => i18n.setLocale(msg.locale),
    'app.skills': (msg) => skillRouter.registerRemote(msg.skills ?? []),
    'app.config': (msg) => {
      const cfg = msg.config ?? {};
      if (cfg.llm) aiService.setLlmConfig(cfg.llm);
      if (cfg.mcp) return mcpService.connect(cfg.mcp);
      return undefined;
    },
    // 远程 ASR/TTS 在网关调用；音频不塞 IPC，只回 URL/文件路径
    'api.asr': async (msg) => {
      const text = await apiService.asrTranscribe(msg.audio, msg.config);
      channel.send({ type: 'api.asr.result', id: msg.id, text });
    },
    'api.tts': async (msg) => {
      const playing = await apiService.ttsSynthesize(msg.text, msg.config);
      channel.send({ type: 'api.tts.result', id: msg.id, playing }); // { kind: 'url'|'file'|'base64', value }
    },
    'db.': (msg) => dbService.handle(msg),
  };

  function replyError(id, err) {
    channel.send({
      type: id && String(id).startsWith('db-') ? 'db.result' : 'ai.error',
      id, ok: false, error: String(err?.message ?? err),
    });
  }

  async function handle(msg) {
    if (!msg || typeof msg.type !== 'string') return;
    const prefix = Object.keys(routes)
      .filter(p => p.endsWith('.') ? msg.type.startsWith(p) : msg.type === p || msg.type.startsWith(p + '.'))
      .sort((a, b) => b.length - a.length)[0];
    if (!prefix) { replyError(msg.id, new Error(i18n.t('ai.unknownType', { type: msg.type }))); return; }
    try { await routes[prefix](msg); }
    catch (err) { replyError(msg.id, err); }
  }

  function bind() {
    const listener = (msg) => { void handle(msg); };
    channel.addListener('message', listener);
    return () => channel.removeListener?.('message', listener);
  }

  return { handle, bind };
}

module.exports = { createController };
