/**
 * 应用配置。
 *
 * 原则：所有可能含密钥的内容都从环境变量/构建时注入，禁止硬编码进仓库。
 * 方案允许 ASR / LLM / TTS 走 API，因此这里给出三类 API 的统一配置结构。
 */

import { Platform } from 'react-native';
import type { VoiceSessionConfig } from '../core/voice/types';
import { DEFAULT_SESSION_CONFIG } from '../core/voice/types';
import appConfig from '../../app.config.json';
import runtimeAppJson from '../../app.json';

export type AsrBackend = 'sherpa' | 'api' | 'whisper.rn';
export type LlmBackend = 'llama.rn' | 'api';
export type TtsBackend = 'sherpa' | 'api' | 'system';

export interface ApiEndpointConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** TTS 音色（如 zh-CN-XiaoxiaoNeural） */
  voice?: string;
  /** TTS 提供商（builtin / openai_audio） */
  provider?: string;
  /** 额外请求头，如组织 ID */
  headers?: Record<string, string>;
}

export interface AppConfig {
  /** 通用 API Key：所有接口（ASR/LLM/TTS/MCP/Skill）共用同一个 key，由 __APP_CONFIG__ 注入 */
  apiKey?: string;
  session: VoiceSessionConfig;
  asr: { backend: AsrBackend; api?: ApiEndpointConfig; sherpa?: { modelDir: string; modelType: string } };
  llm: { backend: LlmBackend; api?: ApiEndpointConfig; llama?: { modelFile: string; nCtx: number; nGpuLayers: number } };
  tts: { backend: TtsBackend; api?: ApiEndpointConfig; sherpa?: { modelDir: string; modelType: string } };
  /** MCP 网关（model-proxy），支持 sse / streamable-http 两种传输；启用后自动发现工具 */
  mcp?: {
    enabled: boolean;
    name?: string;
    transport?: 'sse' | 'streamable-http';
    /** MCP 路径（如 /mcp/ 或 /mcp/default/），host 取 API_BASE。url 为完整地址（兼容外部注入，优先） */
    path?: string;
    url?: string;
    apiKey?: string;
    headers?: Record<string, string>;
    keepAliveMs?: number;
    only?: string[];
    /** 用户 token 请求头名（服务端 oauth_authorize_url 返回时优先用返回的；这里作兜底配置） */
    oauthTokenHeader?: string;
  };
  /** 远程 Skill 清单地址（返回 { skills: [...] }） */
  remoteSkills?: { baseUrl?: string; apiKey?: string; retryCount?: number; refreshMs?: number };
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
  /** 慢提示间隔上限（毫秒，默认 6000）：指数递增到此封顶，避免 24s 这种超长静默 */
  slowPromptCapMs?: number;
  /**
   * LLM 总超时（毫秒，默认 12000）：超过即判失败并走安抚，不等底层 30s 默认超时。
   * 配合 slowPromptMs.llm（默认 3s）使用：3s 慢提示 → 12s 超时安抚。
   */
  llmTimeoutMs?: number;
  /** TTS 合成/播报总超时（毫秒，默认 20000）。超时即走安抚，不等到底层默认超时 */
  ttsTimeoutMs?: number;
  /** ASR 识别超时（毫秒，默认 10000） */
  asrTimeoutMs?: number;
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

/** 当前环境的 API 基地址（由 config:sync 按 APP_ENV 写入 app.json） */
export const API_BASE = runtimeAppJson.apiBaseUrl || '';
/** 当前环境 dev/test/pro（由 config:sync 写入 app.json），用于设置页显示 */
export const APP_ENV = (runtimeAppJson as { env?: string }).env || 'pro';
/** 应用版本（app.config.json，config:sync 会同步到原生） */
export const APP_VERSION = (appConfig as { version?: string }).version || '1.0.0';
/** 三端 API 前缀：ASR(STT) / LLM / TTS 各自独立路径 */
export const API_ENDPOINTS = {
  asr: `${API_BASE}/voice/v1`,
  llm: `${API_BASE}/llm/v1`,
  tts: `${API_BASE}/voice/v1`,
};

export const config: AppConfig = {
  apiKey: injected.apiKey ?? (appConfig as { apiKey?: string }).apiKey ?? '',
  session: {
    ...DEFAULT_SESSION_CONFIG,
    ...(appConfig.session ?? {}),
    ...(injected.session ?? {}),
  },
  asr: {
    backend: injected.asr?.backend ?? (appConfig as any).asr?.backend ?? 'sherpa',
    api: injected.asr?.api ?? { ...(appConfig as any).asr?.api, baseUrl: API_ENDPOINTS.asr },
    sherpa: injected.asr?.sherpa ?? (appConfig as any).asr?.sherpa,
  },
  llm: {
    backend: injected.llm?.backend ?? (appConfig as any).llm?.backend ?? 'api',
    api: injected.llm?.api ?? { ...(appConfig as any).llm?.api, baseUrl: API_ENDPOINTS.llm },
    llama: injected.llm?.llama ?? (appConfig as any).llm?.llama,
  },
  tts: {
    backend: injected.tts?.backend ?? (appConfig as any).tts?.backend ?? 'system',
    api: injected.tts?.api ?? { ...(appConfig as any).tts?.api, baseUrl: API_ENDPOINTS.tts },
    sherpa: injected.tts?.sherpa ?? (appConfig as any).tts?.sherpa,
  },
  mcp: (() => {
    const m = injected.mcp ?? (appConfig as { mcp?: AppConfig['mcp'] }).mcp;
    if (!m) return m;
    // path 优先：host 取 API_BASE，拼出完整 url；外部注入的完整 url 仍兼容
    const url = m.url || (m.path ? `${API_BASE}${m.path.startsWith('/') ? m.path : '/' + m.path}` : '');
    return { ...m, url };
  })(),
  remoteSkills: injected.remoteSkills ?? (appConfig as { remoteSkills?: AppConfig['remoteSkills'] }).remoteSkills,
  streamTokens: injected.streamTokens ?? false,
  retryTimes: injected.retryTimes ?? 2,
  voicePrompts: injected.voicePrompts ?? true,
  slowPromptRepeat: injected.slowPromptRepeat ?? 2,
  slowPromptCapMs: injected.slowPromptCapMs ?? 6000,
  llmTimeoutMs: injected.llmTimeoutMs ?? 45000,
  ttsTimeoutMs: injected.ttsTimeoutMs ?? 30000,
  asrTimeoutMs: injected.asrTimeoutMs ?? 10000,
  slowPromptMs: {
    // ASR 慢提示关闭：识别中不播「正在识别中」，只在失败时播「没听清」，避免两种声音叠加
    asr: injected.slowPromptMs?.asr ?? 0,
    // LLM 正常回复常需 2-4s，2s 阈值太短会频繁误播「让我想想」；调大到 6s
    llm: injected.slowPromptMs?.llm ?? 6000,
    tts: injected.slowPromptMs?.tts ?? 1500,
  },
  builtins: injected.builtins ?? { location: true, time: true },
  debug: injected.debug ?? false,
};

/**
 * 通用 API Key：所有接口（ASR/LLM/TTS/MCP/Skill）共用同一个 key。
 * 优先取顶层 config.apiKey（由 __APP_CONFIG__ 注入），为空时回退到各模块自己配的 key。
 */
export function getApiKey(fallback?: string): string {
  // 运行时覆盖（设置页填入，SecureStore）优先于编译时注入值
  try {
    const override = require('../core/apiKeyConfig').getApiKeyOverride() as string;
    if (override) return override;
  } catch { /* 模块未加载时忽略 */ }
  return config.apiKey || fallback || '';
}

/** 模型根目录：Android 用 assets/ 或 Files，iOS 用 Documents */
export function modelRoot(): string {
  return Platform.OS === 'ios'
    ? 'Documents'
    : 'file:///android_asset/models';
}
