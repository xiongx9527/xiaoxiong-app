/**
 * 组装工厂：只组装 RN 侧原生音频组件 + 与网关的 AI 桥接。
 *
 * 边界：
 * - RN：KWS / VAD / ASR(本地) / TTS(播放) + VoiceSession 状态机
 * - 网关(nodejs-mobile)：AgentScope / MCP / 工具 / Skill / 远程 API / SQLite
 *
 * 业务编排（工具/Skill/AI）已全部搬到网关，RN 侧不再持有 ToolRegistry/SkillRouter。
 */

import { config } from '../config';
import { t } from './i18n';
import { VoiceSession } from './session/VoiceSession';
import { SherpaKws } from './voice/adapters/sherpaKws';
import { SileroVad } from './voice/adapters/vad';
import { ApiAsr, SherpaAsr } from './voice/adapters/asrAdapters';
import { ApiTts, SherpaTts, SystemTts } from './voice/adapters/ttsAdapters';
import { startNodeRuntime } from './nodejs/runtime';
import { createNodeJsAiHandler } from './nodejs/NodeJsAiHandler';
import type { VoiceComponents } from './voice/types';

export interface BuiltVoice {
  session: VoiceSession;
  components: VoiceComponents;
  /** 注入远程 TTS 的原生播放器（RN 直连 API 模式下播放合成的音频） */
  setAudioPlayer: (play: (uri: string) => Promise<void>) => void;
}

let remoteTtsPlayer: ((uri: string) => Promise<void>) | null = null;

/** 模块级注入远程 TTS 播放器（由 playerSetup 在 App 启动时调用） */
export function setRemoteTtsPlayer(play: (uri: string) => Promise<void>): void {
  remoteTtsPlayer = play;
}

export function buildVoiceSession(): BuiltVoice {
  const keywords = config.session.keywords.includes('__WAKE_WORD__')
    ? [t('kws.keyword')]
    : config.session.keywords;

  // 原生音频组件（RN 侧）
  const kws = new SherpaKws({
    keywords,
    threshold: config.session.kwsThreshold,
  });
  const vad = new SileroVad({ silenceMs: config.session.endpointSilenceMs });
  // ASR/TTS 远程 API 由 RN 直连（token 是远程 API 自己验证的，服务端鉴权）
  const asr = config.asr.backend === 'api' && config.asr.api
    ? new ApiAsr(config.asr.api)
    : new SherpaAsr(config.asr.sherpa?.modelType ?? 'zipformer', config.asr.sherpa?.modelDir);
  const tts = config.tts.backend === 'api' && config.tts.api
    ? new ApiTts(config.tts.api, async (uri) => {
      if (!remoteTtsPlayer) throw new Error(t('error.ttsPlayerMissing'));
      await remoteTtsPlayer(uri);
    })
    : config.tts.backend === 'system'
      ? new SystemTts()
      : new SherpaTts(config.tts.sherpa?.modelType ?? 'vits', config.tts.sherpa?.modelDir);

  // AI Handler：嵌入式网关（nodejs-mobile）承载全部 AI 编排
  const nodeReady = startNodeRuntime();
  const aiHandler = nodeReady ? createNodeJsAiHandler() : undefined;
  if (!aiHandler) {
    // 网关不可用：会话仍可用于按键说话 + 本地 ASR，但无 AI 回复
    // （错误事件由 VoiceSession 的 KWS/启动逻辑上报）
  }

  const components: VoiceComponents = { kws, vad, asr, tts, aiHandler: aiHandler ?? undefined };
  const session = new VoiceSession(components, config.session);
  return {
    session,
    components,
    setAudioPlayer: (play) => { remoteTtsPlayer = play; },
  };
}

/** 把配置/远程 Skill 注入网关（网关侧负责 MCP 工具与 Skill 编排） */
export function configureGateway(cfg: {
  llm?: { apiKey: string; baseUrl: string; model: string };
  mcp?: { name?: string; url: string; transport?: 'sse' | 'streamable-http'; apiKey?: string; headers?: Record<string, string>; keepAliveMs?: number };
  remoteSkills?: Array<{ name: string; description?: string; keywords: string[]; tool: string; passthroughText?: boolean }>;
}): void {
  void import('./nodejs/runtime').then(m => {
    m.sendToNode({ type: 'app.config', config: cfg } as any);
    if (cfg.remoteSkills) m.setNodeSkills(cfg.remoteSkills);
  });
}
