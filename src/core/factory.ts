/**
 * 组装工厂：组装 RN 侧原生音频组件 + AI 编排。
 *
 * - RN：KWS / VAD / ASR / TTS + VoiceSession 状态机
 * - AI：RnAiHandler（AgentScope Agent + RnChatModel）+ Toolkit（本地工具 / MCP / Skill）
 * - 持久化：sqliteBridge（expo-sqlite）
 *
 * 全部运行在 RN 单 JS 上下文，无嵌入式 Node.js 网关 / IPC。
 */

import { config } from '../config';
import { t } from './i18n';
import { VoiceSession } from './session/VoiceSession';
import { SherpaKws } from './voice/adapters/sherpaKws';
import { SileroVad } from './voice/adapters/vad';
import { ApiAsr, SherpaAsr } from './voice/adapters/asrAdapters';
import { ApiTts, SherpaTts, SystemTts } from './voice/adapters/ttsAdapters';
import { createRnAiHandler } from './ai/RnAiHandler';
import { setDataReportEmitter } from './tools/dataReportTool';
import { setDataListEmitter } from './tools/dataListTool';
import { setOpenLinkEmitter } from './tools/openLinkTool';
import { setOAuthSuccessHandler } from './auth/oauthFlow';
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
      if (!remoteTtsPlayer) throw new Error('TTS player not injected');
      await remoteTtsPlayer(uri);
    })
    : config.tts.backend === 'system'
      ? new SystemTts()
      : new SherpaTts(config.tts.sherpa?.modelType ?? 'vits', config.tts.sherpa?.modelDir);

  // AI Handler：RN 侧直接编排（AgentScope 风格 + 远程 LLM API），不依赖嵌入式 nodejs 网关
  const aiHandler = createRnAiHandler();
  if (!aiHandler) {
    // LLM API 未配置：会话仍可用于按键说话 + 本地 ASR，但无 AI 回复
  }

  const components: VoiceComponents = { kws, vad, asr, tts, aiHandler: aiHandler ?? undefined };
  const session = new VoiceSession(components, config.session);
  // 系统工具 show_data_report → session 事件：工具执行时 emit dataReport 给 App
  setDataReportEmitter(p => session.emitDataReport(p));
  // 系统工具 show_data_list → session 事件：工具执行时 emit dataList 给 App（好价等侧边列表）
  setDataListEmitter(p => session.emitDataList(p));
  // 系统工具 open_link → session 事件：用户确认后 emit 给 App 打开 WebView
  setOpenLinkEmitter(url => session.emitOpenLink(url));
  // OAuth 授权成功 → 自动续问（校验 turnId，期间被打断则丢弃）
  setOAuthSuccessHandler((question, turnId) => { void session.askQuestion(question, turnId); });
  return {
    session,
    components,
    setAudioPlayer: (play) => { remoteTtsPlayer = play; },
  };
}
