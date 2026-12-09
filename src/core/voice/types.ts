/**
 * 语音闭环统一类型定义。
 *
 * 设计目标：业务层只依赖这里的接口，不直接依赖 sherpa-onnx / llama.rn / 云厂商 SDK。
 * 更换底层实现时只需替换 adapters 目录下的适配器，业务代码不动。
 */

export type PlatformOS = 'ios' | 'android' | 'web';

/** 语音流水线事件类型 */
export type VoiceEventType =
  | 'preparing' // 准备中（KWS 加载）
  | 'failed' // 准备失败（KWS 模型加载失败）
  | 'ready' // 准备完成
  | 'idle'
  | 'wake' // KWS 命中
  | 'listening' // 开始采集用户语音
  | 'recognizing' // VAD 检测到语音，正在 ASR 识别
  | 'asrStateChange' // 识别子状态切换（collecting/recognizing/success/failed），text 携带状态值
  | 'speechStart' // VAD 检测到语音开始
  | 'speechEnd' // VAD 检测到语音结束
  | 'asrPartial' // ASR 中间结果
  | 'asrFinal' // ASR 最终结果
  | 'queued' // 识别成功/插话入队，排队等出栈升级为正流程
  | 'bargeInText' // 插话识别文字（播报期间，独立通道，不入定稿队列）
  | 'llmStart' // LLM 开始生成
  | 'llmThinking' // LLM 思考链增量（仅模型返回 thinking 时才有）
  | 'llmDelta' // LLM 流式增量（正文）
  | 'llmDone' // LLM 生成结束
  | 'ttsStart' // TTS 开始播报
  | 'ttsEnd' // TTS 播报结束
  | 'answerDone' // 回答流程完成（成功/失败由 ttsStatus 表达）
  | 'bargeIn' // 用户打断
  | 'dataReport' // skill 驱动的系统工具 show_data_report 触发的报表展示（光球下方，含追问按钮）
  | 'dataList' // skill 驱动的系统工具 show_data_list 触发的侧边列表（好价等场景）
  | 'openLink' // 系统工具 open_link：用户确认后在 App 内 WebView 打开链接
  | 'error';

/** 数据列表条目（追问列表等） */
export interface DataListItem {
  icon?: string;
  title: string;
  link?: string;
}
/** 数据列表载荷（DataListPanel 用） */
export interface DataListPayload {
  /** 列表标题（skill 驱动，优先于 skillName / 兜底文案） */
  title?: string;
  scene?: string;
  skillName?: string;
  items: DataListItem[];
  style?: { accent?: string; icon?: string; compact?: boolean };
}

/** 报表列元数据（name 展示名，value 数据 key） */
export interface ReportColumn {
  name: string;
  value: string;
}
/** 报表行数据 */
export type ReportRow = Record<string, string | number>;
/** 报表支持的图表类型（pie 不支持，回退明细表） */
export type DataReportChartType = 'column' | 'bar' | 'line';

/** 报表块：仿 app-product 的 ReportBlock（chart/table/image） */
export type ReportBlock =
  | { type: 'chart'; columns: ReportColumn[]; rows: ReportRow[]; chartType?: string; imageUrl?: string }
  | { type: 'table'; columns: ReportColumn[]; rows: ReportRow[] }
  | { type: 'image'; url: string; title?: string };

/** 报表载荷（metadata.payload） */
export interface DataReportPayload {
  title?: string;
  blocks: ReportBlock[];
  /** 推荐追问（有才显示追问列表，点条目直接追问） */
  followUps?: string[];
  /** 追问列表标题（skill 可传，默认「你还可以这样问」） */
  followUpsTitle?: string;
}

export interface VoiceEvent {
  type: VoiceEventType;
  sessionId: string;
  timestamp: number;
  text?: string;
  error?: Error;
  metadata?: Record<string, unknown>;
}

export type VoiceEventListener = (event: VoiceEvent) => void;

/** 唤醒词检测适配器 */
export interface IKws {
  /** 开始常驻监听；命中选择通过 onKeywordDetected 回调 */
  start(): Promise<void>;
  stop(): Promise<void>;
  feedAudio(pcm: Int16Array): void;
  onKeywordDetected(cb: (keyword: string) => void): void;
  readonly running: boolean;
}

/** 语音活动检测适配器 */
export interface IVad {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** 喂入音频，返回当前帧是否判定为语音（本地门控：只把人声喂给 ASR） */
  feedAudio(pcm: Int16Array): boolean;
  onSpeechStart(cb: () => void): void;
  onSpeechEnd(cb: (segment: Int16Array) => void): void;
  /** 插话模式：提高阈值、多帧确认，过滤 TTS 残留回声（可选） */
  setBargeInMode?(on: boolean): void;
  /** 新一轮开始前重置缓冲/状态，避免上一轮的音频/计时残留影响识别（可选） */
  reset?(): void;
}

/** 语音识别适配器（端侧或 API） */
export interface IAsr {
  transcribe(audio: Int16Array): Promise<string>;
  /** 支持流式的实现可覆写；返回中间文本 */
  feedStreaming?(pcm: Int16Array): string | undefined;
  reset(): void;
}

/** 大模型适配器（端侧 GGUF 或 API） */
export interface ILlm {
  /**
   * 流式生成。每产生一段文本调用 onToken。
   * 返回完整文本。
   */
  generate(
    prompt: string,
    onToken: (token: string) => void,
    signal?: AbortSignal,
  ): Promise<string>;
  abort(): void;
}

/** 语音合成适配器（端侧或 API） */
export interface ITts {
  /** 把一段文本加入播报队列；返回该段播报完成的 Promise */
  enqueue(text: string): Promise<void>;
  /**
   * 短提示专用通道：HTTP 整段合成 + 直接播放，不进主播报队列。
   * 提示音（「我在」「让我想想」）必须走这条：一旦占住串行播放队列，合成超时会把
   * 后续回答播报堵在队尾，表现为「都没播报了」。可选实现，未提供时调用方回退 MP3。
   */
  enqueuePrompt?(text: string, timeoutMs?: number): Promise<void>;
  /** 提示音缓存是否已就绪（命中即可零延迟走 TTS，唤醒音据此决定播 TTS 还是 MP3） */
  hasPromptCache?(text: string): boolean;
  /** 后台预热提示音缓存：合成写盘但不播放，失败静默（真正播放时会再试） */
  prewarmPrompts?(texts: string[]): void;
  /** 暂停/停止当前播报（打断时调用） */
  stop(): Promise<void>;
  /** 播报期间是否应由会话层暂停 KWS/ASR 音频馈入（避免自唤醒） */
  readonly pauseMicWhileSpeaking: boolean;
}

/** AI 处理器签名：可插入自定义逻辑、工具调用、Skill 路由 */
export type AiHandler = (
  text: string,
  ctx: AiContext,
) => Promise<string> | AsyncGenerator<string, string, unknown>;

export interface AiContext {
  sessionId: string;
  /** 本轮标识（VoiceSession.generation）：每轮递增，授权成功回调据此判断是否仍有效 */
  turnId: number;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  signal: AbortSignal;
  emit: (event: VoiceEvent) => void;
  callTool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  /** 网关按句回调：收到即播，实现边生成边合成（可选，不提供则由会话层攒句） */
  onSentence?: (sentence: string) => void;
}

export interface VoiceSessionConfig {
  /** 唤醒词；为空则跳过 KWS（push-to-talk 模式） */
  keywords: string[];
  kwsThreshold: number;
  /** 端点检测静音时长（毫秒） */
  endpointSilenceMs: number;
  /** 是否流式 ASR（影响首响延迟） */
  streamingAsr: boolean;
  /** 是否在播报时暂停麦克风（一般应为 true） */
  pauseMicWhileSpeaking: boolean;
  /** LLM 输出按句切分后送入 TTS，降低首响 */
  splitSentences: boolean;
  /** 唤醒后无输入：先问「还在吗」的等待毫秒 */
  wakePromptMs: number;
  /** 唤醒后无输入：问过「还在吗」后再等多少毫秒自动退下 */
  wakeExitMs: number;
  /** 播报结束后的回声静默窗（毫秒）：期间不喂 VAD/ASR，防尾音自问自答；越小越快接住追问 */
  echoGuardMs: number;
}

export const DEFAULT_SESSION_CONFIG: VoiceSessionConfig = {
  // 唤醒词由 config 层按 locale 注入（i18n），这里只放占位标识
  keywords: ['__WAKE_WORD__'],
  kwsThreshold: 0.8,
  endpointSilenceMs: 600, // 说完话后连续 600ms 静音即提交（容忍词间停顿）
  streamingAsr: true,
  pauseMicWhileSpeaking: true,
  splitSentences: true,
  wakePromptMs: 5000,
  wakeExitMs: 6000,
  echoGuardMs: 500,
};

export interface VoiceComponents {
  kws: IKws;
  vad: IVad;
  asr: IAsr;
  /** LLM 在网关侧；RN 侧不需要本地 LLM（保留可选以兼容无网关兜底） */
  llm?: ILlm;
  tts: ITts;
  aiHandler?: AiHandler;
}
