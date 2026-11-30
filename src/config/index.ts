/**
 * 应用配置。
 *
 * 原则：所有可能含密钥的内容都从环境变量/构建时注入，禁止硬编码进仓库。
 * 方案允许 ASR / LLM / TTS 走 API，因此这里给出三类 API 的统一配置结构。
 */

import { Platform } from 'react-native';
import type { VoiceSessionConfig } from '../core/voice/types';
import { DEFAULT_SESSION_CONFIG } from '../core/voice/types';

export type AsrBackend = 'sherpa' | 'api' | 'whisper.rn';
export type LlmBackend = 'llama.rn' | 'api';
export type TtsBackend = 'sherpa' | 'api' | 'system';

export interface ApiEndpointConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 额外请求头，如组织 ID */
  headers?: Record<string, string>;
}

export interface AppConfig {
  session: VoiceSessionConfig;
  asr: { backend: AsrBackend; api?: ApiEndpointConfig; sherpa?: { modelDir: string; modelType: string } };
  llm: { backend: LlmBackend; api?: ApiEndpointConfig; llama?: { modelFile: string; nCtx: number; nGpuLayers: number } };
  tts: { backend: TtsBackend; api?: ApiEndpointConfig; sherpa?: { modelDir: string; modelType: string } };
  /** MCP 网关（model-proxy），支持 sse / streamable-http 两种传输；启用后自动发现工具 */
  mcp?: {
    enabled: boolean;
    name?: string;
    transport?: 'sse' | 'streamable-http';
    url: string;
    apiKey?: string;
    headers?: Record<string, string>;
    keepAliveMs?: number;
    only?: string[];
  };
  /** 远程 Skill 清单地址（返回 { skills: [...] }） */
  remoteSkills?: { baseUrl: string; apiKey?: string; retryCount?: number; refreshMs?: number };
  /**
   * 是否逐字下发 ai.token（默认 false，按性能优先）。
   * 关闭时网关只发 ai.sentence（按句，频率低），RN 收到即 TTS；
   * 开启时额外发 ai.token 供逐字动画/调试，IPC 消息数显著增加。
   */
  streamTokens?: boolean;
  /** ASR / TTS 失败重试次数（默认 2，即最多调用 3 次） */
  retryTimes?: number;
  /**
   * 慢提示阈值（毫秒）：某阶段超过该时间仍无结果，播报安抚语。
   * 默认 ASR 1500 / LLM 3000 / TTS 2000；0 = 关闭该阶段慢提示。
   */
  slowPromptMs?: { asr?: number; llm?: number; tts?: number };
  /**
   * 提示是否语音播报（默认 true，照顾不看屏幕场景：开车/闭眼/盲用）。
   * 关闭时只在 UI 文字显示；开启时慢提示/失败安抚都会经 TTS 播报。
   */
  voicePrompts?: boolean;
  /**
   * 慢提示最多重复几次（默认 2，即首播 + 2 次重复 = 3 次）。
   * 0 = 只播一次；设很大可近似循环，但不建议无限循环（会吵）。
   * 每次间隔 = slowPromptMs 对应阶段阈值。
   */
  slowPromptRepeat?: number;
  /** 内置定位/时间工具与 Skill（默认开启） */
  builtins?: { location?: boolean; time?: boolean };
  /** 是否打印调试日志 */
  debug: boolean;
}

/**
 * 从全局注入的 __APP_CONFIG__ 读取配置；没有则使用默认端侧配置。
 * 构建/运行时可用 Babel 插件或原生桥接注入，避免把密钥写进代码。
 */
declare const __APP_CONFIG__: Partial<AppConfig> | undefined;

function injectedConfig(): Partial<AppConfig> {
  try {
    return typeof __APP_CONFIG__ !== 'undefined' ? __APP_CONFIG__ : {};
  } catch {
    return {};
  }
}

const injected = injectedConfig();

export const config: AppConfig = {
  session: { ...DEFAULT_SESSION_CONFIG, ...(injected.session ?? {}) },
  asr: {
    backend: injected.asr?.backend ?? 'sherpa',
    api: injected.asr?.api,
    sherpa: injected.asr?.sherpa,
  },
  llm: {
    backend: injected.llm?.backend ?? 'llama.rn',
    api: injected.llm?.api,
    llama: injected.llm?.llama,
  },
  tts: {
    backend: injected.tts?.backend ?? 'sherpa',
    api: injected.tts?.api,
    sherpa: injected.tts?.sherpa,
  },
  mcp: injected.mcp,
  remoteSkills: injected.remoteSkills,
  streamTokens: injected.streamTokens ?? false,
  retryTimes: injected.retryTimes ?? 2,
  voicePrompts: injected.voicePrompts ?? true,
  slowPromptRepeat: injected.slowPromptRepeat ?? 2,
  slowPromptMs: {
    asr: injected.slowPromptMs?.asr ?? 1500,
    llm: injected.slowPromptMs?.llm ?? 3000,
    tts: injected.slowPromptMs?.tts ?? 2000,
  },
  builtins: injected.builtins ?? { location: true, time: true },
  debug: injected.debug ?? false,
};

/** 模型根目录：Android 用 assets/ 或 Files，iOS 用 Documents */
export function modelRoot(): string {
  return Platform.OS === 'ios'
    ? 'Documents'
    : 'file:///android_asset/models';
}
