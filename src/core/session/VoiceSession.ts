/**
 * 语音会话状态机：把 KWS → VAD → ASR → LLM → TTS 串成闭环，并处理打断。
 *
 * 业务侧只看到 start()/stop()/onEvent()/pushToTalk()，不接触 feedAudio/completion/enqueue 等底层调用。
 */

import type {
  VoiceComponents,
  VoiceEvent,
  VoiceEventListener,
  VoiceSessionConfig,
  AiContext,
  DataReportPayload,
  DataListPayload,
} from '../voice/types';
import { DEFAULT_SESSION_CONFIG } from '../voice/types';
import { t, getLocale } from '../i18n';
import { config } from '../../config';
import { withRetry } from '../utils/retry';
import { splitIntoSentences, firstSegmentCut } from '../voice/modelPaths';
import { startFeedRecord, pushFeedChunk, finishFeedRecord, getFeedRecordPath } from '../voice/adapters/feedRecorder';
import { getWakeConfig } from './wakeConfig';
import { IdleExitMonitor } from './idleExit';
import { isBargeInEnabled, getBargeInQueueLength } from '../bargeInConfig';
import { isAutoExitEnabled } from '../autoExitConfig';
import { getLlmConfig } from '../llmConfig';
import { getPromptTtsConfig, onPromptTtsConfigChange } from '../promptTtsConfig';
import { StreamingAsr } from '../voice/adapters/streamingAsr';
import { setTtsPlaybackCallbacks, isTtsQueueEmpty } from '../voice/adapters/ttsAdapters';
import { playSootheSound, isSootheSoundReady, isAudioPlaying, type SootheSoundKey } from '../audio/sootheSounds';
import { stopPlaybackEcho } from '../audio/aec3';
import { sqlite } from '../storage/sqliteBridge';

/** 提示播放方式：auto=有 MP3 用 MP3 否则 TTS；mp3=强制本地 MP3；tts=强制 TTS 合成 */
export type PromptMode = 'auto' | 'mp3' | 'tts';
import {
  configureAudioSession,
  releaseAudioSession,
  onAudioInterrupted,
} from '../audio/audioSession';

type Phase = 'preparing' | 'failed' | 'idle' | 'wake' | 'listening' | 'thinking' | 'answering' | 'done';

/** debug：最后一段实际送给 TTS 的文本（验证温度/数字读法） */
let lastSpokenText = '';
export function getLastSpokenText(): string { return lastSpokenText; }

import { hasMeaningfulText } from './textFilter';
export { hasMeaningfulText } from './textFilter';

export class VoiceSession {
  readonly id: string;
  private phase: Phase = 'preparing';
  private listeners = new Set<VoiceEventListener>();
  private history: AiContext['history'] = [];
  private abortController: AbortController | null = null;
  private paused = false;
  private disposed = false;
  // 流式 ASR：唤醒后建立 WS，边说边传，partial 显示草稿区
  private streamingAsr: StreamingAsr | null = null;
  /** base_url 不可用时的后台重连定时器：网络恢复后自动连上 */
  private asrReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** WS+HTTP 同域，WS 重试耗尽视为服务不可用：停止采集、静默后台重连，不提示「听不到」 */
  private asrServiceDown = false;
  isAsrServiceDown(): boolean { return this.asrServiceDown; }
  /** 调试：最近一次插话识别的结果（触发次数/文本/是否唤醒词） */
  private bargeInDebug = { count: 0, text: '', wake: false, ts: 0 };
  getBargeInDebug(): typeof this.bargeInDebug { return { ...this.bargeInDebug }; }
  private streamPartial = '';   // 当前流式识别草稿
  private ttsFirstSegmentDone = false; // 本轮首段是否已切出（首段固定5字，只切一次）
  private static readonly TTS_FIRST_CHARS = 5;
  private static readonly CHAR_LIMIT = 20; // 字数兜底：累计这么多字且是完整句（句末标点结尾）才定稿
  private asrSilenceTimer: ReturnType<typeof setTimeout> | null = null; // ASR 静默定稿兜底（不依赖 VAD）
  private static readonly ASR_SILENCE_MS = 1500; // 距最后一条 partial 这么久没新结果 → 说完了
  private currentReply = '';    // 当前播报文本：用于过滤「播报声被识别成插话」的回声
  private echoClearTimer: ReturnType<typeof setTimeout> | null = null; // 延迟清除比对基准，覆盖播报结束后的尾音

  /**
   * 判断识别文字是否是「播报声回声」：仅在播报结束后的静默窗内、且与刚播报文本整句高度一致才丢弃。
   * 注意：绝不能用「字符重合率」比对历史回复——中文常用字少，会把正常识别（如「今天天气」）误杀。
   * 播报静默窗外一律不判回声，正常说话不受影响。
   */
  private isPlaybackEcho(text: string): boolean {
    // 静默窗外（currentReply 已清）不判回声，避免误杀正常识别
    const reply = this.currentReply.trim();
    if (!reply) return false;
    const clean = (s: string) => s.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').toLowerCase();
    const a = clean(text), b = clean(reply);
    if (a.length < 4 || b.length < 4) return false;
    // 只用严格整句包含：回声通常是播报原文的整句或子串；相似度过低时不误判
    return b.includes(a) || a.includes(b);
  }
  /**
   * 两段慢提示：
   * - llmSlow：「让我想想」——完成识别 → 开始吐字
   */
  private llmSlowCancel: (() => void) | null = null;

  /** 完成识别后启动：等 LLM 开始吐字（受慢提示开关控制，时间可配） */
  private startLlmSlow(): void {
    this.stopLlmSlow();
    const llmCfg = getLlmConfig();
    if (!llmCfg.slowPromptEnabled) return;
    this.llmSlowCancel = this.slowPrompt('soothe.slow.llm', llmCfg.slowPromptMs, 'slow.llm');
  }
  private stopLlmSlow(): void {
    this.llmSlowCancel?.();
    this.llmSlowCancel = null;
    // 注意：不能调 stopAudioFile()——TTS 播放和提示音共用 currentSound，会把正在播的 TTS 掐掉，
    // 导致播报中断且 notifySpeechDone 不触发、光球卡在 answering。只清 timer 即可。
  }

  /** 停止所有慢提示（打断/报错/播报结束时） */
  private stopThinkingSlow(): void {
    this.stopLlmSlow();
  }

  /** 回答/播报流程进行中：为 true 时不安排「还在吗」（避免正在回答却提示还在吗） */
  private answeringActive = false;
  /** ASR 识别在途（onSpeechEnd→识别完成）：为 true 时不安排「还在吗」 */
  private recognizing = false;
  /** 本轮文本已提交 LLM：VAD 定稿与 ASR 静默兜底两条路径竞争，谁先提交锁住，避免同一句进两次 LLM */
  private textSubmitted = false;
  /** ASR 识别在途：VAD 可能在 1 秒内连续触发两次定稿，第二次会把第一次的 generation 冲掉、
   *  导致第一句（唤醒后紧跟的那句）的识别结果丢失、要说两遍。识别在途时忽略后续定稿 */
  private utteranceInFlight = false;
  private static readonly UTTERANCE_GUARD_MS = 8000;
  /** 进入「识别中」的时间戳：识别太快时也要让进度环至少可见一小段时间 */
  private recognizingStartedAt = 0;
  /** KWS 模型加载期间的音频缓存（约 3s）：就绪后回放，避免第一遍唤醒词丢失 */
  private preKwsBuffer: Int16Array[] = [];
  /** 正在听的子状态：采集中 / ASR识别中 / ASR识别成功 / ASR识别失败 */
  private asrState: 'collecting' | 'recognizing' | 'success' | 'failed' = 'collecting';
  getAsrState(): typeof this.asrState { return this.asrState; }
  /** 切换识别子状态并立即通知 UI（不等定时器轮询，图标和文字同步） */
  private setAsrState(s: typeof this.asrState): void {
    if (this.asrState === s) return;
    if (s === 'recognizing') this.recognizingStartedAt = Date.now();
    // asrState 与 recognizing 字段同步：离开识别中时必须清 recognizing，
    // 否则 canPrompt() 里 !recognizing 永远 false → idleExit「还在吗」永不计时。
    if (s !== 'recognizing') this.recognizing = false;
    this.asrState = s;
    this.emit('asrStateChange', s);
  }
  /** ASR WS 是否已就绪（连接中时为 false） */
  getAsrReady(): boolean { return this.streamingAsr?.isReady() ?? false; }
  /** 本次识别是否为插话（触发时看主流程状态：不是识别中就是插话） */
  private currentIsBargeIn = false;

  /** ASR/LLM 报错时结束本轮：也走 done 终态（思考/播报失败都是流程完成），统一收口 */
  private endRoundOnError(): void {
    this.stopThinkingSlow();
    if (this.asrSilenceTimer) { clearTimeout(this.asrSilenceTimer); this.asrSilenceTimer = null; }
    this.streamPartial = '';
    this.emit('ttsEnd');
    // 思考失败也算整个流程完成 → done，之后由 completeAnswer 出栈/回听态
    this.completeAnswer();
  }
  /** 播报「我在」等提示音期间门控 VAD，避免把自己的声音当成用户指令定稿 */
  private ducking = false;
  private duckTimer: ReturnType<typeof setTimeout> | null = null;

  /** 开启门控并在 durationMs 后自动解除（durationMs<=0 表示不自动解除） */
  private setDucking(on: boolean, durationMs = 0): void {
    if (this.duckTimer) { clearTimeout(this.duckTimer); this.duckTimer = null; }
    this.ducking = on;
    this.idleExitCheck(); // 门控变化重算「还在吗」计时
    if (on && durationMs > 0) {
      this.duckTimer = setTimeout(() => { this.ducking = false; this.duckTimer = null; this.idleExitCheck(); }, durationMs);
    }
  }
  private offAudioInterrupt: (() => void) | null = null;
  /** 提示音 TTS 开关变化订阅：打开时触发缓存预热 */
  private offPromptTts: (() => void) | null = null;
  private _sentenceFromHandler = false;
  /** LLM 逐句吐字累积（用于超时时把已回复内容合并存一条历史） */
  private pendingAssistantText = '';
  /** 本轮报表/列表 payload（工具在 LLM 生成中 emit，随 assistant 回复一起落库） */
  private pendingMediaPayload: string | null = null;
  private ttsWatchdog: ReturnType<typeof setTimeout> | null = null;
  /** LLM 仍在流式吐字：此时 TTS 队列暂时空不代表播报结束，不能提前 notifySpeechDone */
  private llmStreamActive = false;
  /** 空闲退下状态机（独立监听「还在吗/退下」两段静音，统一 arm/cancel） */
  private readonly idleMonitor: IdleExitMonitor;

  /** 调试：距「还在吗」/「退下」还剩多少毫秒 */
  getIdleDebug(): { stage: number; toStillThereMs: number; toExitMs: number; canPrompt: boolean; block: string } {
    return this.idleMonitor.getDebug();
  }
  /** 每轮对话递增；超时/失败后旧请求迟到的回调（onToken/onSentence）据此丢弃 */
  private generation = 0;
  /** 用户是否正在说话（VAD 语音区间内）：退下计时只在「正在听且未识别」时生效 */
  private speechActive = false;
  /** KWS 模型是否加载成功：失败时禁止一切唤醒 */
  private kwsReady = false;
  /** TTS 整段失败兜底：同一轮（generation）只播一次 MP3，避免多句失败重复提示 */
  private ttsFailureNotifiedGeneration = -1;

  constructor(
    private readonly components: VoiceComponents,
    private readonly config: VoiceSessionConfig = DEFAULT_SESSION_CONFIG,
  ) {
    this.id = `vs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    this.idleMonitor = new IdleExitMonitor({
      getState: () => ({
        phase: this.phase, speechActive: this.speechActive, recognizing: this.recognizing,
        answeringActive: this.answeringActive, ducking: this.ducking, disposed: this.disposed,
      }),
      getTiming: () => getWakeConfig(),
      // 不要在 playPrompt 之外再 setDucking(true,1500)：playPrompt→playPromptMp3 自己会
      // setDucking(true,8000)+finally 解除。重复的 1500ms 定时器会在 MP3 播完前解除门控，
      // 尾音被 VAD 检出 → idleExit cancel → stage 归零 → 15s 后又播一遍「还在吗」。
      onStillThere: () => { this.playPrompt('wake.stillThere'); },
      onExit: () => { this.setDucking(true); this.playPrompt('wake.bye'); this.interrupt(); },
    });
    // TTS 真正出声时：停慢提示 + 门控 VAD/ASR（播报声不被识别）；播完结束 speaking 态
    setTtsPlaybackCallbacks(
      // TTS 真正出声：用 bargeInMode 高阈值过滤播报声，而不是 ducking 完全掐断 VAD。
      // 之前 ducking=true 让 feedAudio 直接 return，播报期间插话/唤醒词兜底都收不到音频。
      () => {
        this.stopThinkingSlow();
        if (isBargeInEnabled()) this.components.vad.setBargeInMode?.(true);
        // 不再压低播报音量：AEC 已真正启用（voice processing 消除回声），KWS 能直接听到
        // 唤醒词，无需靠压低 TTS 帮忙。之前这里一开播就压到 0.5，全程小声；且播报被
        // 打断时 onDone 不触发，音量永久卡在 0.5，连「我在」提示音都变小。
      },
      () => {
        // LLM 还在吐字时队列可能暂时空（下一句还没 enqueue），200ms debounce 会误判播报结束。
        // 此时不收尾；等 llmDone 时若队列已空会主动收尾。
        if (this.llmStreamActive) return;
        this.notifySpeechDone(true); // 播报结束统一收尾
      },
      () => this.feedTtsWatchdog(), // 每段播完喂看门狗，多段串行不会误超时
    );
    // 设置页打开「提示音用 TTS 合成」后立即后台预热缓存：
    // 用户关掉设置再唤醒时，缓存已就绪，「我在」可零延迟走 TTS。
    this.offPromptTts = onPromptTtsConfigChange(() => { if (getPromptTtsConfig().enabled) this.prewarmPrompts(); });
  }

  onEvent(cb: VoiceEventListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** 系统工具 show_data_report 触发：向 UI 发报表展示事件 */
  emitDataReport(payload: DataReportPayload): void {
    this.emit('dataReport', undefined, { payload });
  }

  /** 系统工具 show_data_list 触发：向 UI 发侧边列表展示事件（好价等场景） */
  emitDataList(payload: DataListPayload): void {
    this.emit('dataList', undefined, { payload });
  }

  /** 系统工具 open_link 触发：用户确认后向 UI 发打开链接事件（App 内 WebView） */
  emitOpenLink(url: string): void {
    this.emit('openLink', undefined, { url });
  }

  private emit(type: VoiceEvent['type'], text?: string, metadata?: Record<string, unknown>): void {
    // 记录本轮 payload：dataReport/dataList 在 LLM 生成中 emit，早于 assistant 回复落库
    if (type === 'dataReport' || type === 'dataList') {
      const p = (metadata as { payload?: unknown } | undefined)?.payload;
      if (p) this.pendingMediaPayload = JSON.stringify({ type: type === 'dataReport' ? 'report' : 'list', payload: p });
    }
    const event: VoiceEvent = {
      type, sessionId: this.id, timestamp: Date.now(), text, metadata,
    };
    this.listeners.forEach(cb => cb(event));
  }

  private setPhase(p: Phase): void {
    this.phase = p;
    // 兜底：进入听态时必须清掉识别中标记。否则某条识别提前返回路径漏清 recognizing，
    // 会卡住 idleExit（blk:recognizing，"还在吗"永不计时）且后续识别状态错乱。
    if (p === 'listening') this.recognizing = false;
    this.idleExitCheck(); // 状态变化即重算「还在吗」计时：非听态一律清零
  }

  get currentPhase(): Phase { return this.phase; }

  /** 启动常驻链路：KWS 一直跑，VAD/ASR 由唤醒触发 */
  async start(): Promise<void> {
    const { kws, vad, asr, llm, tts } = this.components;
    void llm; void tts; void asr;
    // KWS 是本地核心能力：启动失败要明确报错（不静默降级成"永远唤不醒"），
    // 但仍继续启动 VAD，让 push-to-talk（按键说话）可用。
    try {
      await kws.start();
      this.kwsReady = true;
      kws.onKeywordDetected(async keyword => {
        if (this.disposed) return;
        // 任何阶段检测到唤醒词，都先彻底清理：
        // 唤醒词音频绝不能被 ASR 识别后送进 LLM（generation++ 作废进行中的识别/LLM）。
        this.generation++;
        this.abortController?.abort();
        this.components.vad.setBargeInMode?.(false); // 清空 VAD 缓冲语音段
        this.speechActive = false;
        this.streamingAsr?.abortTurn();               // 作废在途 task + 丢弃 ASR 缓冲音频（不关连接）
        // 终止一切：停 TTS（作废合成/播放队列 + 停止当前播放）
        void this.components.tts.stop();
        // 播报/思考中还要停掉播报状态与慢提示
        if (this.phase === 'answering' || this.phase === 'thinking') {
          await this.interrupt();
        }
        this.emit('wake', keyword);
        await this.beginListening();
      });
      // 回放模型加载期间缓存的音频：用户第一遍「你好小熊」可能就落在这段里
      const buffered = this.preKwsBuffer;
      this.preKwsBuffer = [];
      for (const frame of buffered) kws.feedAudio(frame);
    } catch (err) {
      this.kwsReady = false;
      this.emit('error', undefined, {
        error: err as Error,
        reason: 'kws-unavailable',
      });
    }
    await vad.start();

    // 音频焦点被系统/其它 App 抢占 → 视为打断，停止播报并回收会话
    this.offAudioInterrupt = onAudioInterrupted(() => {
      if (this.disposed) return;
      void this.interrupt();
    });

    vad.onSpeechStart(() => {
      this.speechActive = true;
      // 一开口就是「识别中」：VAD 确认语音后 ASR 已在流式识别，进度环要立刻出现；
      // 「采集中」只表示等待用户开口（声波），不再覆盖说话全过程。
      this.setAsrState('recognizing');
      this.cancelIdleTimers();
      // 每轮说话开一个新 task（duplex 复用同一连接，不 close）：startTurn 幂等，
      // 若连接已死则自动重建；否则只发新 run-task。
      void this.openAsrTurn();
      this.emit('speechStart');
    });
    vad.onSpeechEnd(async segment => {
      if (this.disposed) return;
      this.speechActive = false;
      // 不要插话：只有 listening 阶段才识别。主流程忙（思考/播报）时的话直接丢弃，
      // 只有「你好小熊」唤醒词能打断主流程（KWS 回调独立处理）。
      const isBargeIn = false;
      // 只有 listening 才接受语音段；一旦定稿进了 LLM（thinking）或播报（answering）就不再收。
      if (this.phase !== 'listening') return;
      if (this.ducking) return; // 播报门控中：播报声/残留
      // 不再因 WS 未 ready 就丢弃：网络弱时 WS 可能连不上（isReady=false），
      // 但 VAD 段音频是完整的，handleUtterance 有 HTTP 兜底，必须让它定稿进 LLM，否则卡死。
      await this.handleUtterance(segment, isBargeIn);
    });

    if (this.kwsReady) {
      this.setPhase('idle');
      this.emit('ready'); // 准备完成 → 界面进入待唤醒
    } else {
      // KWS 加载失败：致命状态，禁止一切唤醒（只能重试）
      this.setPhase('failed');
      this.emit('failed');
    }
    void asr;
  }

  /** 按键说话：跳过 KWS，直接进入监听（KWS 加载失败时禁止） */
  async pushToTalk(): Promise<void> {
    // KWS 加载失败/加载中：禁止一切唤醒（模型没就绪，唤不醒）
    if (!this.kwsReady) return;
    // 唤醒/监听中再点 → 退下；其余情况（idle）→ 进入监听
    if (this.phase === 'wake' || this.phase === 'listening' || this.phase === 'answering') {
      await this.interrupt();
      return;
    }
    await this.beginListening();
  }

  /**
   * 确保有可用的流式 ASR 连接。
   * 每轮说话前调用：若上一轮已 finish 关闭，则新建；正在使用则复用。
   * WS 握手异步进行，握手完成前的 PCM 由 StreamingAsr 内部缓冲，不丢字。
   */
  private ensureStreamingAsr(): void {
    // duplex 长连接：连接活着（含握手中）就复用，不再每轮 close+新建。
    // 握手期间 feed() 把 PCM 缓存进 pending，task-started 后自动 flush，不丢开头字。
    // 只有连接已死（服务端空闲断开/出错）才重建。
    if (this.streamingAsr) {
      if (!this.streamingAsr.isDead()) { this.asrServiceDown = false; return; }
      this.streamingAsr.close();
      this.streamingAsr = null;
    }
    if (!config.asr.api) return;
    this.asrServiceDown = false;
    this.cancelAsrReconnect();
    const sasr = new StreamingAsr(config.asr.api);
    this.streamingAsr = sasr;
    void sasr.open(this.asrCallbacks(sasr)).then(() => {
      // 连上了：停掉后台重连，恢复采集
      this.asrServiceDown = false;
      this.cancelAsrReconnect();
    }).catch(() => {
      if (this.streamingAsr === sasr) this.streamingAsr = null;
      this.asrServiceDown = true;
      // base_url 不可用：后台定时重试，网络恢复后自动连上（静默进行）
      this.scheduleAsrReconnect();
    });
  }

  /** 构造 ASR 回调（每轮复用同一连接，回调里按传入的 sasr 判断是否是当前连接） */
  private asrCallbacks(sasr: StreamingAsr) {
    return {
      onPartial: (text: string, isFinal: boolean) => {
        // 收到服务端消息 = 服务可用，清掉任何残留的 DOWN 标记
        this.asrServiceDown = false;
        this.streamPartial = text;
        // ASR 静默定稿兜底：partial 停了这么久 = 用户说完了（不依赖 VAD，避开 voiced 死锁）
        if (!isFinal && text && this.phase === 'listening') {
          if (this.asrSilenceTimer) clearTimeout(this.asrSilenceTimer);
          this.asrSilenceTimer = setTimeout(() => {
            this.asrSilenceTimer = null;
            if (this.disposed || this.phase !== 'listening') return;
            void this.finalizeByCharLimit();
          }, VoiceSession.ASR_SILENCE_MS);
        }
        if (!isFinal && !this.isPlaybackEcho(text)) {
          this.setAsrState('recognizing');
          if (this.currentIsBargeIn) this.emit('bargeInText', text);
          else this.emit('asrPartial', text);
          if (this.phase === 'listening' && this.speechActive &&
              text.length > VoiceSession.CHAR_LIMIT && /[。！？.!?][，,。！？.!?\s]*$/.test(text)) {
            void this.finalizeByCharLimit();
          }
        }
      },
      onDisconnected: () => {
        // 服务端空闲断开：重建连接，避免下次说话喂进死连接识别不了
        if (this.streamingAsr === sasr) {
          this.streamingAsr = null;
          if (!this.disposed) this.ensureStreamingAsr();
        }
      },
      onError: () => {
        // 只认当前连接且未就绪的错误：旧连接关闭/完成的 error 不能把已恢复的服务标成 DOWN
        if (this.streamingAsr === sasr && !sasr.isReady()) this.asrServiceDown = true;
        if (this.answeringActive && (this.phase === 'listening' || this.phase === 'idle')) {
          this.answeringActive = false;
          this.completeAnswer();
        }
      },
    };
  }

  /**
   * 开一轮 ASR（每轮识别前调用）：确保连接存在，然后 startTurn 发新 run-task。
   * force=true 用于唤醒/丢弃缓冲（强制重置缓冲并开新 task，不复用上一轮残留音频）。
   */
  private async openAsrTurn(force = false): Promise<void> {
    if (!config.asr.api) return;
    this.ensureStreamingAsr(); // 连接死了才重建
    const sasr = this.streamingAsr;
    if (!sasr) return;
    try { await sasr.startTurn(this.asrCallbacks(sasr), force); } catch { /* onError 已处理 */ }
  }

  /** 建连失败后：每 3 秒静默重连一次，直到成功或会话结束 */
  private scheduleAsrReconnect(): void {
    if (this.disposed || this.asrReconnectTimer) return;
    this.asrReconnectTimer = setTimeout(() => {
      this.asrReconnectTimer = null;
      if (this.disposed) return;
      // 仅在没有可用连接时才重试；speaking 时不建连，避免与播报抢资源
      if (!this.streamingAsr && this.phase !== 'answering') this.ensureStreamingAsr();
      else if (!this.streamingAsr) this.scheduleAsrReconnect();
    }, 3000);
  }

  private cancelAsrReconnect(): void {
    if (this.asrReconnectTimer) { clearTimeout(this.asrReconnectTimer); this.asrReconnectTimer = null; }
  }

  private async beginListening(): Promise<void> {
    // 音频会话失败不应阻断监听（configureAudioSession 是可选增强）
    try { await configureAudioSession({ category: 'playAndRecord', activate: true }); } catch { /* ignore */ }
    this.components.asr.reset();
    // 新一轮开始：重置 VAD 缓冲/计时，避免上一轮残留（buffer 积压、mergeTimer）影响本轮识别
    this.components.vad.reset?.();
    startFeedRecord(); // 诊断：开始记录本轮喂给 ASR 的音频
    // 新一轮开始：取消上一轮残留的 ASR 静默兜底，避免旧定时把新草稿误定稿
    if (this.asrSilenceTimer) { clearTimeout(this.asrSilenceTimer); this.asrSilenceTimer = null; }
    this.streamPartial = '';
    this.textSubmitted = false; // 新一轮：解除上一轮的提交锁
    // 唤醒时刻强制开新 task（复用连接）：丢弃唤醒词期间已缓冲的音频，
    // 否则「你好小熊」会被 ASR 识别后送进 LLM。
    void this.openAsrTurn(true);
    this.setPhase('listening');
    this.emit('listening');
    // 唤醒/回听态 = 采集中（声波），清掉上一轮的 success/failed/recognizing 残留
    this.setAsrState('collecting');
    // 播「我在」期间门控 VAD（自己的声音，不识别）；播完立即解除，不续静默窗——
    // 之前 setDucking(true,3000) + finally 再续 1.5s，导致唤醒后 4.5s 采不到用户紧跟的话。
    // 超时保险 8s（回调丢失时兜底解除），正常播完 ~1s 就解除。
    if (config.voicePrompts !== false) {
      const tts = this.components.tts;
      // 开关打开且缓存已就绪：零延迟走 TTS，唤醒音与播报音色一致。
      // 缓存未就绪（首次/刚开开关）：先播 MP3 保证唤醒零延迟，后台预热，下次唤醒走 TTS。
      // 不用 enqueue 合成唤醒音：唤醒瞬间连接池刚被 stop() 清空，冷握手会吞掉用户第一句。
      if (getPromptTtsConfig().enabled && tts.hasPromptCache?.(t('wake.ack'))) {
        this.playPromptTts(t('wake.ack'), 'wake.ack');
      } else {
        this.playPromptMp3('wake.ack');
        this.prewarmPrompts();
      }
    }
    this.scheduleIdleExit();
  }

  /** 音频馈入：由麦克风 PCM 流调用；播报期间可选暂停 VAD/ASR，但 KWS 始终工作以支持唤醒词打断 */
  feedAudio(pcm: Int16Array): void {
    if (this.disposed) return;
    // KWS 始终喂：播报期间喊「你好小熊」要能打断（系统 AEC 消除回声 + 唤醒词阈值防误触）。
    // 模型还在加载（kwsReady=false）时先缓存最近 ~3s 音频，加载完回放——
    // 否则 App 启动后第一遍「你好小熊」正好落在加载期，被直接丢弃，用户要喊两遍。
    if (!this.kwsReady) {
      this.preKwsBuffer.push(pcm);
      if (this.preKwsBuffer.length > 30) this.preKwsBuffer.shift();
    } else {
      this.components.kws.feedAudio(pcm);
    }
    // paused 只停 VAD/ASR（AEC 关闭时播报暂停采集），不影响 KWS
    if (this.paused) return;
    // 提示音门控（ducking）期间不喂 VAD/ASR（自己的提示声，防误识别）。
    // 插话检测门槛：插话开关必须开。KWS 始终喂，唤醒词打断不受影响。
    const bargeInOn = isBargeInEnabled();
    if (this.ducking) return;
    // WS+HTTP 同域都不可用：不采集（不喂 VAD/ASR），静默等后台重连恢复
    if (this.asrServiceDown) return;
    const canDetectSpeech = this.phase === 'listening'
      || (this.phase === 'thinking' && bargeInOn)
      // 播报期始终让 VAD 跑（高阈值过滤播报声）：检测到人声就把 TTS 音量压低，
      // 播报声小了本地 KWS 才听得到「你好小熊」——这是没 AEC 时唯一的打断路径。
      // 是否真的做插话识别另由 onSpeechEnd 的 AEC 门槛决定。
      || (this.phase === 'answering' && bargeInOn);
    if (!canDetectSpeech) return;
    // VAD 继续跑（负责断句），但不筛帧：listening 阶段每帧都实时喂给流式 ASR。
    // 之前用 isVoice 筛帧会把爆破音间隙、确认前的开头帧丢掉，导致「今天天气」丢字。
    this.components.vad.feedAudio(pcm);
    // 只挡设备播放声（自己的 TTS/提示音），避免把播报声喂进 ASR。
    if (this.phase === 'listening' && this.streamingAsr && !isAudioPlaying()) {
      this.streamingAsr.feed(pcm);
      pushFeedChunk(pcm); // 诊断：记录喂给 ASR 的音频
      this.asrDiag.fed++; // 诊断：累计喂给 WS 的帧数
    }
  }

  /** 取消「还在吗/退下」（委托 idleMonitor） */
  private cancelIdleTimers(): void { this.idleMonitor.cancel(); }

  /** 状态变化统一触发重算（委托 idleMonitor）；自动退下关闭时不安排任何退下计时 */
  private idleExitCheck(): void {
    if (!isAutoExitEnabled()) { this.idleMonitor.cancel(); return; }
    this.idleMonitor.sync();
  }

  /** 是否允许提示「还在吗」（委托 idleMonitor） */
  private canIdlePrompt(): boolean { return this.idleMonitor.getDebug().canPrompt; }

  /** 兼容旧调用：经 idleExitCheck 统一判断自动退下开关 */
  private scheduleIdleExit(): void { this.idleExitCheck(); }

  /** 打断：停止 TTS 与 LLM 生成，回到可唤醒状态 */
  async interrupt(): Promise<void> {
    this.cancelIdleTimers();
    this.stopThinkingSlow(); // 打断即停止思考慢提示
    this.generation++; // 打断即作废当前轮，迟到结果不播报
    this.textSubmitted = false; // 打断作废本轮提交锁
    this.abortController?.abort();
    if (this.ttsWatchdog) { clearTimeout(this.ttsWatchdog); this.ttsWatchdog = null; }
    if (this.answerGuardTimer) { clearTimeout(this.answerGuardTimer); this.answerGuardTimer = null; }
    // KWS 打断：取消未定稿的累加计时，清空草稿，避免打断后冒出旧 LLM 调用
    this.answeringActive = false;
    this.paused = false;
    // 打断后播报尾音还在麦克风里：设可配置静默窗（默认 0.5s），期间 KWS 仍可唤醒，
    // 但 ASR/VAD 暂停，避免尾音被当成新指令识别成乱码。
    this.setDucking(true, this.config.echoGuardMs);
    this.components.vad.setBargeInMode?.(false);
    this.cancelAsrReconnect();
    this.streamingAsr?.abortTurn(); // 作废在途 task，不关连接（下一轮复用）
    // 打断即作废：取消未定稿的 ASR 静默兜底，避免打断后冒出旧 LLM 调用
    if (this.asrSilenceTimer) { clearTimeout(this.asrSilenceTimer); this.asrSilenceTimer = null; }
    this.streamPartial = '';
    if (this.echoClearTimer) { clearTimeout(this.echoClearTimer); this.echoClearTimer = null; }
    this.currentReply = '';
    // 先同步回到 idle 并通知（点击立即响应，不被异步清理卡住）
    this.setPhase('idle');
    this.emit('bargeIn');
    // 打断播放：报告给 aec3（未启用则 no-op），否则 aec3 会误以为还在播、压住近端
    stopPlaybackEcho();
    // 异步清理放后台，不阻塞状态切换。
    // 关键：打断/退下后不能 deactivate 音频会话——麦克风采集（AudioQueue）依赖会话 active，
    // deactivate 后 KWS 收不到音频，喊「你好小熊」再也唤不醒。只停 TTS，会话保持 active。
    void this.components.tts.stop().catch(() => {});
  }

  /**
   * 播报降级链：主 TTS → 系统 TTS（OS 自带，主 TTS 故障时仍能"听得见"）→ 仅 UI 文字。
   * 不看屏幕场景下，系统 TTS 是安抚提示能发声的最后保障。
   */
  private speakWithFallback(text: string, soundKey?: SootheSoundKey): void {
    if (config.voicePrompts === false) return;
    const { tts } = this.components;
    void withRetry(() => tts.enqueue(text), {
      retries: 1,
      onAttempt: (n, e) => this.emit('error', undefined, { error: e, phase: 'tts-fallback', attempt: n }),
    }).catch(() => {
      // 不用系统 TTS（用户明确不要系统播报，且会与远程 TTS 叠加双声音）。
      // 主 TTS 故障直接切静态 MP3（本地打包，最可靠）
      if (soundKey && isSootheSoundReady(soundKey)) {
        this.playPromptMp3(soundKey);
      }
      // 都没有则无声，文字已在上层 emit
    });
  }

  /** 语音/文字双通道提示：不看屏幕时也能感知状态（开车/闭眼/盲用） */
  /** 统一播放提示 MP3：播放期间门控 VAD/ASR，避免自己的提示音（我在/让我想想/正在识别…）
   *  被麦克风收进去识别成用户说话。8s 超时保险，防止播放回调丢失导致永久门控。 */
  private playPromptMp3(key: SootheSoundKey): void {
    this.setDucking(true, 8000);
    void playSootheSound(key)
      .catch(() => { /* 播报失败不中断会话 */ })
      .finally(() => { this.setDucking(false); });
  }

  /**
   * TTS 播提示音：走独立通道（enqueuePrompt：HTTP 整段合成 + 3s 超时 + 不进主队列），
   * 失败立即回退本地 MP3。播放期间门控 VAD/ASR，与 MP3 提示音行为一致。
   * 提示音文字不进对话卡片（「我在」「让我想想」等只是语音提示，不是回答内容）。
   */
  private playPromptTts(text: string, mp3Key?: SootheSoundKey): void {
    const ttsPrompt = this.components.tts.enqueuePrompt;
    if (!ttsPrompt) { if (mp3Key) this.playPromptMp3(mp3Key); return; }
    this.setDucking(true, 8000);
    void ttsPrompt.call(this.components.tts, text, 3000)
      .catch(() => (mp3Key && isSootheSoundReady(mp3Key)) ? playSootheSound(mp3Key) : Promise.resolve())
      .catch(() => { /* 提示音失败不中断会话 */ })
      .finally(() => { this.setDucking(false); });
  }

  /** 所有固定提示音文本（预热缓存用，与 playPrompt/slowPrompt 的 key 保持一致） */
  private promptTexts(): string[] {
    return [
      t('wake.ack'), t('wake.stillThere'), t('wake.bye'),
      t('soothe.slow.llm'), t('soothe.llm'),
    ];
  }

  /** 预热提示音 TTS 缓存：开关打开时调用，让唤醒音等固定提示音零延迟走 TTS */
  prewarmPrompts(): void {
    if (!getPromptTtsConfig().enabled) return;
    this.components.tts.prewarmPrompts?.(this.promptTexts());
  }

  /**
   * 统一提示播放入口：TTS 和 MP3 都从这里走。
   * mode='auto'（默认）有对应 MP3 就播 MP3，没有就 TTS 合成；
   * mode='mp3' 强制本地 MP3（提示音，绝不合成）；mode='tts' 强制 TTS 合成。
   */
  private playPrompt(
    key: string,
    params?: Record<string, string>,
    soundKey?: SootheSoundKey,
    mode: PromptMode = 'auto',
  ): void {
    const text = t(key, params);
    // 设置页开关「提示音用 TTS 合成」：只影响 auto（显式 mp3/tts 保持调用方原意）。
    const effectiveMode: PromptMode = (mode === 'auto' && getPromptTtsConfig().enabled) ? 'tts' : mode;
    // 唤醒问候/告别：直接播预录制 MP3（"小熊"voice），不走 TTS 合成、不往对话卡片塞文字
    const mp3Key = (key === 'wake.ack' || key === 'wake.stillThere' || key === 'wake.bye') ? key as SootheSoundKey : soundKey;

    // TTS 提示音必须走独立通道（enqueuePrompt：HTTP 整段合成 + 3s 超时 + 不进主队列）。
    // 之前复用 enqueue，提示音合成慢/超时会占住串行播放队列，回答播报全排在队尾 →「都没播报了」。
    if (effectiveMode === 'tts' && this.components.tts.enqueuePrompt) {
      this.playPromptTts(text, mp3Key);
      return;
    }

    if (effectiveMode !== 'tts' && mp3Key && isSootheSoundReady(mp3Key)) {
      // 唤醒提示音播完保持 listening（等用户说话），不发 ttsEnd（否则界面会退回待唤醒）
      this.playPromptMp3(mp3Key);
      return; // MP3 播报后不再走系统 TTS，也不显示文字
    }
    // 提示音文字不上对话卡片（用户明确要求）；无 MP3 时直接 TTS 合成这句
    this.speakWithFallback(text, soundKey);
  }

  /**
   * 整段播报统一入口：每句失败都收口到这里，同一轮（generation）只兜底一次。
   * TTS 合成/播放失败时 enqueue 会 reject —— 静默处理，不提示也不切系统 TTS。
   */
  /** TTS 播报文本清洗：去掉 emoji / 特殊符号，避免 TTS 把它们读成奇怪音色或杂音。
   *  屏幕文字（llmDelta）保留原样，只有送 TTS 的文本清洗。 */
  /**
   * 常用单位/符号转中文读法（在字符白名单过滤前调用）：
   * 字母类单位（m/s、kg、pH…）白名单会放行，TTS 会读成「m斜杠s」「k g」；符号类（±×≈√）会被过滤。
   * 统一转成中文，数字+单位整体替换，保证读数自然。按「长单位优先」顺序，避免短单位先替换破坏长单位。
   */
  private normalizeUnits(text: string): string {
    const isEn = getLocale().startsWith('en');
    // 英文环境：字母单位本就可读（m/s、kg 英文 TTS 能念），只需处理会被静默吞掉的符号
    // （±×÷≈√ 等）与化学式下标，避免读成奇怪的字母。
    if (isEn) {
      return text
        .replace(/≈/g, ' approximately ').replace(/≠/g, ' not equal to ')
        .replace(/≤/g, ' less than or equal to ').replace(/≥/g, ' greater than or equal to ')
        .replace(/×/g, ' times ').replace(/÷/g, ' divided by ')
        .replace(/±/g, ' plus or minus ').replace(/∓/g, ' minus or plus ')
        .replace(/∑/g, ' sum of ').replace(/∫/g, ' integral of ')
        .replace(/√/g, ' square root of ').replace(/∞/g, ' infinity ')
        // 这些符号不在 SPEAKABLE 白名单里，英文分支若不转成英文读法会被直接吞掉（中文分支有对应处理）
        .replace(/π/g, ' pi ')
        .replace(/→/g, ' to ').replace(/←/g, ' from ').replace(/↑/g, ' up ').replace(/↓/g, ' down ')
        .replace(/ⁿ/g, ' to the nth power ')
        .replace(/㎡/g, ' square meters ')
        .replace(/²/g, ' squared ').replace(/³/g, ' cubed ')
        .replace(/CO₂/g, ' carbon dioxide ').replace(/CO2/g, ' carbon dioxide ')
        .replace(/O₂/g, ' oxygen ').replace(/O2/g, ' oxygen ')
        .replace(/H₂O/g, ' water ').replace(/H2O/g, ' water ')
        .replace(/℃/g, ' degrees Celsius ')
        .replace(/%/g, ' percent ');
    }
    // 中文环境：数字+单位整体转成中文读法，按「长单位优先」顺序
    const withNumber: Array<[RegExp, string]> = [
      [/([\d.]+)\s*m\/s²/g, '$1米每二次方秒'],
      [/([\d.]+)\s*km\/h/g, '$1千米每小时'],
      [/([\d.]+)\s*m\/s/g, '$1米每秒'],
      [/([\d.]+)\s*kg\/m³/g, '$1千克每立方米'],
      [/([\d.]+)\s*kg/g, '$1千克'],
      [/([\d.]+)\s*mg/g, '$1毫克'],
      [/([\d.]+)\s*km/g, '$1千米'],
      [/([\d.]+)\s*cm/g, '$1厘米'],
      [/([\d.]+)\s*mm/g, '$1毫米'],
      [/([\d.]+)\s*㎡|m²/g, '$1平方米'],
      [/([\d.]+)\s*m³/g, '$1立方米'],
      [/([\d.]+)\s*kW·h|([\d.]+)\s*kWh/g, '$1千瓦时'],
      [/([\d.]+)\s*kW/g, '$1千瓦'],
      [/([\d.]+)\s*Ω/g, '$1欧姆'],
      [/([\d.]+)\s*Hz/g, '$1赫兹'],
      [/([\d.]+)\s*Pa/g, '$1帕'],
      [/([\d.]+)\s*N/g, '$1牛'],
      [/([\d.]+)\s*W/g, '$1瓦'],
      [/([\d.]+)\s*V/g, '$1伏'],
      [/([\d.]+)\s*A\b/g, '$1安'],
      [/([\d.]+)\s*J\b/g, '$1焦'],
      [/([\d.]+)\s*mol/g, '$1摩尔'],
    ];
    let out = text;
    for (const [re, rep] of withNumber) out = out.replace(re, rep);
    const symbols: Array<[RegExp, string]> = [
      [/≈/g, '约等于'], [/≠/g, '不等于'], [/≤/g, '小于等于'], [/≥/g, '大于等于'],
      [/×/g, '乘以'], [/÷/g, '除以'], [/±/g, '正负'], [/∓/g, '负正'],
      [/∑/g, '求和'], [/∫/g, '积分'], [/√/g, '根号'], [/∞/g, '无穷大'], [/π/g, '派'],
      [/→/g, '到'], [/←/g, '从'], [/↑/g, '上升'], [/↓/g, '下降'],
      [/ⁿ/g, '的n次方'], [/²/g, '的平方'], [/³/g, '的立方'],
    ];
    for (const [re, rep] of symbols) out = out.replace(re, rep);
    out = out
      .replace(/CO₂/g, '二氧化碳').replace(/CO2/g, '二氧化碳')
      .replace(/O₂/g, '氧气').replace(/O2/g, '氧气')
      .replace(/H₂O/g, '水').replace(/H2O/g, '水')
      .replace(/NaCl/g, '氯化钠')
      .replace(/pH\s*=?\s*([\d.]+)/gi, '酸碱度$1');
    out = out
      .replace(/\bm\/s\b/g, '米每秒').replace(/\bkm\/h\b/g, '千米每小时')
      .replace(/\bkg\b/g, '千克').replace(/\bmg\b/g, '毫克')
      .replace(/\bkW\b/g, '千瓦').replace(/\bΩ\b/g, '欧姆');
    return out;
  }

  /** 送进 TTS 前的文本清洗（移植 app-product 的 sanitizeForSpeech）：
   *  - 数字小数点明确读成「点」：TTS 引擎对 "18.1" 的 "." 常静默忽略，读成「十八 一」丢小数点
   *    （0.03、温度小数等场景都因此读错）；
   *  - 去 HTML/Markdown/URL/路径，字符白名单兜底，避免念出标签、链接；
   *  - 只剩标点时返回空，避免送 TTS 合成失败。 */
  private cleanForTts(text: string): string {
    const SPEAKABLE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{L}\p{N}，。！？、；：「」『』（）,.!?;:'"() -]/u;
    // 先转常用单位/符号（在白名单过滤前，否则符号被过滤、字母单位被读成字母）
    let out = this.normalizeUnits(text)
      .replace(/[\p{Extended_Pictographic}\u{1F000}-\u{1FAFF}\u2600-\u27BF\uFE0F\u200D]/gu, '') // emoji
      .replace(/<\s*(script|style)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ')
      .replace(/<\/?(br|div|p|li|ul|ol|tr|td|th|h[1-6]|section|article|blockquote|pre)\b[^>]*>/gi, ' ')
      .replace(/<\/?[a-zA-Z][^>]*>/g, '')
      .replace(/<\/?[a-zA-Z][^>]*$/g, ' ') // 流式切一半的残留标签
      .replace(/```[a-zA-Z0-9+#-]*/g, ' ')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/&[a-zA-Z#0-9]+;/g, ' ')
      .replace(/^[ \t]*>[ \t]?/gm, '')
      .replace(/^[ \t]*[-*+][ \t]+/gm, '')
      .replace(/^[ \t]*([-*_])\1{2,}[ \t]*$/gm, '')
      .replace(/【《》（）()\[\]{}】/g, ' ') // 括号类换成空格
      // 温度/百分比符号：中文环境转中文读法（符号不在白名单会被过滤或读成字母）；
      // 英文环境 normalizeUnits 已转英文读法，这里只补 °（度数）
      .replace(/°\s*[CF]|℃/gi, getLocale().startsWith('en') ? ' degrees Celsius ' : '摄氏度')
      .replace(/°/g, getLocale().startsWith('en') ? ' degrees ' : '度')
      .replace(/(\d+(?:\.\d+)?)\s*%/g, getLocale().startsWith('en') ? '$1 percent ' : '百分之$1')
      .replace(/%/g, getLocale().startsWith('en') ? ' percent ' : '百分之')
      .replace(/\s+/g, ' ');
    // 字符白名单
    let speakable = '';
    for (const ch of out) if (SPEAKABLE.test(ch)) speakable += ch;
    out = speakable;
    // 关键：小数点明确读出，否则 TTS 引擎忽略 "." →「十八 一」而非「十八点一」
    // 中文读「点」；英文读 " point "（英文 TTS 虽能读 "."，显式写出更稳，且与中文分支对称）
    out = out.replace(/(\d)\.(\d)/g, getLocale().startsWith('en') ? '$1 point $2' : '$1点$2');
    out = out.replace(/\s+/g, ' ').trim();
    // 只剩标点 → 返回空，不送 TTS
    if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{L}\p{N}]/u.test(out)) return '';
    return out;
  }

  private speak(text: string): void {
    const gen = this.generation;
    const spoken = this.cleanForTts(text);
    lastSpokenText = spoken; // debug：记录最后一段实际送给 TTS 的文本
    console.log('[TTS-DIAG] speak', gen, 'len=' + spoken.length, 'qEmpty=' + isTtsQueueEmpty(), 'llm=' + this.llmStreamActive, 'phase=' + this.phase);
    if (!spoken) return; // 全是 emoji/符号：不播报
    // 合成开始就喂狗：合成本身可达 7s+，多句串行时不该把下一段合成时间算进超时
    this.feedTtsWatchdog();
    void this.components.tts.enqueue(spoken).catch((e) => {
      console.log('[TTS-DIAG] enqueue-FAIL', gen, (e as Error)?.message, 'llm=' + this.llmStreamActive, 'phase=' + this.phase);
      // 不用系统 TTS 兜底（会与远程 TTS 队列剩余段叠加双声音）。
      // 不提示「播报出了问题」、不 emit error（用户明确不要失败提示）——静默处理。
      // 只有队列空了才收尾——多段播报时某段失败、后续段仍在播，
      // 提前收尾会让 phase 回 listening、文字被隐藏。用 emitEnd=true 避免 UI 标记 failed。
      // 同样要等 LLM 吐字结束：流式期间句间队列会暂时空，提前收尾会让后续文字不播。
      if (isTtsQueueEmpty() && !this.llmStreamActive && this.phase === 'answering') this.notifySpeechDone(true);
    });
  }

  /**
   * 启动"慢提示"：指数递增但封顶（借鉴重试退避 + 业界语音助手）。
   * 首次 base 后逐次翻倍，到 cap 封顶：如 base=1.5s, cap=6s → 1.5s/3s/6s/6s。
   * 有限次数（默认 3 次）+ 封顶，避免 24s 超长静默和无意义重复；阶段完成前 cancel 取消。
   */
  private slowPrompt(key: string, ms: number | undefined, soundKey?: SootheSoundKey): () => void {
    if (!ms || ms <= 0) return () => undefined;
    const max = Math.max(0, config.slowPromptRepeat ?? 2);
    const cap = Math.max(ms, config.slowPromptCapMs ?? 6000);
    let count = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;
    const schedule = (delay: number) => {
      if (cancelled || count > max) return;
      timer = setTimeout(() => {
        if (cancelled) return;
        this.playPrompt(key, undefined, soundKey);
        count++;
        schedule(Math.min(delay * 2, cap)); // 指数递增，到 cap 封顶
      }, delay);
    };
    schedule(ms);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }

  getPendingCount(): number { return 0; } // 兼容旧调用
  getPendingList(): string[] { return []; } // 兼容旧调用
  /** 调试：主流程是否占用 */
  private lastSegmentLen = 0;
  /** 诊断：最近一次识别的 VAD 段长度 / WS 文本 / HTTP 文本 / 喂给WS的帧数 / finish次数 */
  private asrDiag = { segLen: 0, ws: '', http: '', fed: 0, finishes: 0 };
  getAsrDiag(): typeof this.asrDiag { return { ...this.asrDiag }; }
  getFlowDebug(): { answeringActive: boolean; mainRunning: boolean; phase: string; lastSeg: number } {
    return { answeringActive: this.answeringActive, mainRunning: this.isMainFlowRunning(), phase: this.phase, lastSeg: this.lastSegmentLen };
  }

  /** 监督者：主流程空闲（不在 thinking/answering/done、且 answeringActive=false）才出栈 */
  private isMainFlowRunning(): boolean {
    return this.answeringActive || this.phase === 'thinking' || this.phase === 'answering';
  }
  private answerGuardTimer: ReturnType<typeof setTimeout> | null = null;


  /**
   * 触发识别那一刻判断是不是插话：
   * - 已在识别中（recognizing=true）→ 自己就是主流程，不是插话
   * - phase=thinking/answering（主流程在跑）→ 插话
   */
  private isBargeInAtTrigger(): boolean {
    return !this.recognizing && (this.phase === 'thinking' || this.phase === 'answering');
  }

  /** 识别文本是否含唤醒词（播报期 KWS 被播报声干扰时的兜底通道）。
   *  注意变量名不能叫 t，否则遮蔽 i18n 的 t()。 */
  private isWakeWordInText(text: string): boolean {
    const clean = (s: string) => s.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').toLowerCase();
    const txt = clean(text);
    if (!txt) return false;
    const kw = clean(t('kws.keyword')); // 中文「你好小熊」/ 英文「hixiaoxiong」
    if (kw && txt.includes(kw)) return true;
    // 常见 ASR 变体：「小熊」「你好…熊」
    return txt.includes('小熊') || (txt.includes('你好') && txt.includes('熊'));
  }

  /** 字数兜底定稿：>20字且已是完整句（触发处已校验），直接把完整文本送 LLM。
   *  说完话的静音定稿走 handleUtterance；这里只处理「一直说不停口但已是完整句」的情况。 */
  private async finalizeByCharLimit(): Promise<void> {
    // 定稿：取消 ASR 静默定时器，防止同一句二次定稿
    if (this.asrSilenceTimer) { clearTimeout(this.asrSilenceTimer); this.asrSilenceTimer = null; }
    const gen = ++this.generation; // 作废后续 VAD 提交，避免同一句二次定稿
    let text = this.streamPartial.trim();
    this.streamPartial = '';
    // 清洗唤醒词残留
    text = text
      .replace(/^(你好\s*小熊|小熊|你好)[，,。！!\s]*/, '')
      .replace(/(你好\s*小熊)[，,。！!\s]*/g, '')
      .trim();
    // 纯标点（如「。。。。。。」被字数兜底触发）不送 LLM：直接丢弃，保持听态
    if (gen !== this.generation || !hasMeaningfulText(text)) return;
    // 防重：VAD 静音路径可能已提交同一句，锁住则不再二次定稿
    if (this.textSubmitted) return;
    this.textSubmitted = true;
    this.emit('asrFinal', text);
    this.components.vad.reset?.(); // 定稿后清 VAD 缓冲，尾音不带进下一轮
    this.speechActive = false;
    // 字数兜底定稿：让服务端结束在途 task（finish 幂等），不关连接；进 LLM
    void this.streamingAsr?.finish().catch(() => undefined);
    this.answeringActive = true;
    void this.processText(text);
  }

  /**
   * 唯一语音识别入口（正常识别与插话共用）：
   * - isBargeIn=false：主流程空闲时的正常识别，失败提示「没听清」
   * - isBargeIn=true：主流程忙时的插话识别，失败静默
   * 识别成功后都走 enqueueUtterance，由 drainIfIdle 决定是否出栈。
   */
  /** 识别在途锁：VAD 可能在 1 秒内连续触发两次定稿，第二次会冲掉第一次的 generation，
   *  导致唤醒后第一句识别结果丢失（要说两遍）。在途时忽略后续定稿，8s 超时兜底释放 */
  private async handleUtterance(audio: Int16Array, isBargeIn = false): Promise<void> {
    if (this.utteranceInFlight) {
      return;
    }
    this.utteranceInFlight = true;
    const guard = setTimeout(() => { this.utteranceInFlight = false; }, VoiceSession.UTTERANCE_GUARD_MS);
    try { await this.handleUtteranceInner(audio, isBargeIn); }
    finally { clearTimeout(guard); this.utteranceInFlight = false; }
  }

  private async handleUtteranceInner(audio: Int16Array, isBargeIn = false): Promise<void> {
    // 设备正在播报/播提示音时，VAD 提交的多半是播放声，直接丢弃——
    // 否则播放声会经 ASR（尤其 HTTP 兜底）被当成用户指令送进 LLM。
    // 空段（VAD 无有效音频，仅用于复位状态）：绝不读 ASR 残留文本。
    // 之前空段也会调 finish()，拿到 streamPartial 里残留的「我。」→ 没说话却一直识别出「我」。
    if (audio.length === 0) {
      this.streamPartial = '';
      this.setAsrState('failed');
      this.recognizing = false;
      this.emit('asrFinal', '');
      this.setPhase('listening');
      void this.openAsrTurn(); // 复用连接开新 task，清掉残留 partial
      return;
    }
    if (isAudioPlaying() && !isBargeIn) {
      this.setAsrState('failed');
      this.recognizing = false;
      this.emit('asrFinal', '');
      return;
    }
    this.lastSegmentLen = audio.length;
    this.currentIsBargeIn = isBargeIn;
    if (isBargeIn) this.bargeInDebug = { count: this.bargeInDebug.count + 1, text: '', wake: false, ts: Date.now() };
    this.recognizing = true; // 识别在途 → canPrompt 为 false，不提示「还在吗」
    this.setAsrState('recognizing');
    const { aiHandler, llm, tts } = this.components;
    const retries = config.retryTimes ?? 2;
    const gen = ++this.generation; // 本轮标识；超时/失败后旧回调失效

    // ── ASR：必须等服务端定稿（task-finished）拿完整文本，绝不把中间部分句给 LLM ──
    // 增量帧 streamPartial 只是草稿（可能不完整），定稿帧才是完整句子。所以等 finish。
    let text = '';
    try {
      if (this.streamingAsr) {
        text = (await this.streamingAsr.finish()).trim();
      }
      if (!text) text = this.streamPartial.trim();
      // WS 没连上（握手失败/空闲断开）：finish 返回空，边采边喂的音频全丢了。
      // 采集已完整拿到 audio，新建连接一次性识别这段完整音频——不丢这轮语音。
      if (!text && audio.length > 0 && config.asr.api) {
        // 先关掉旧连接（它的 pending 可能与重试音频重复），再用完整 audio 新建连接重识别
        this.streamingAsr?.close();
        this.streamingAsr = null;
        const retryAsr = new StreamingAsr(config.asr.api);
        text = (await retryAsr.transcribeSegment(audio)).trim(); // transcribeSegment 内部会 close
        this.ensureStreamingAsr(); // 重建常驻连接，供下一轮使用
      }
      this.asrDiag = { ...this.asrDiag, segLen: this.lastSegmentLen, ws: text.slice(0, 24) };
    } catch { text = this.streamPartial.trim(); }
    void finishFeedRecord(); // 诊断：把本轮喂给 ASR 的音频写成 WAV，路径显示到 debug 面板
    // 去掉残留的唤醒词前，先用原始文本判断是否是唤醒词（播报期 ASR 兜底打断）。
    // 之前在 replace 之后判断，唤醒词已被删掉，永远判不出来——这才是打断失败的真正原因。
    if (this.currentIsBargeIn && this.isWakeWordInText(text)) {
      this.currentIsBargeIn = false;
      this.bargeInDebug = { ...this.bargeInDebug, text, wake: true }; // 诊断：识别为唤醒词→打断
      this.emit('wake', text);
      void this.components.tts.stop();
      await this.interrupt();
      await this.beginListening();
      return;
    }
    // 去掉残留的唤醒词（唤醒后立即说话时，唤醒词音频常被 ASR 一起识别）：
    // 支持开头及任意位置的「你好小熊/你好 小熊/小熊/你好」，兼容空格与标点分隔。
    text = text
      .replace(/^(你好\s*小熊|小熊|你好)[，,。！!\s]*/, '')
      .replace(/(你好\s*小熊)[，,。！!\s]*/g, '')
      .trim();
    // 空结果 / 纯标点（短噪音被识别成「。」「，」等）：都算没听清，不进队列
    if (!hasMeaningfulText(text)) {
      // 空识别结果（WS 连不上/没听清）：清识别状态、发空 asrFinal 让 UI 退出识别中，
      // 回听态并重建 ASR，避免卡死在 recognizing
      this.setAsrState('failed');
      this.recognizing = false;
      this.emit('asrFinal', '');
      this.setPhase('listening');
      void this.streamingAsr?.finish().catch(() => undefined); // 结束本轮空 task
      void this.openAsrTurn(); // 复用连接开下一轮
      this.scheduleIdleExit();
      return;
    }
    // 播报回声兜底：播报结束后的静默窗内，ASR 可能把残留尾音识别成文字，整段丢弃
    if (this.isPlaybackEcho(text)) {
      this.streamPartial = '';
      this.setAsrState('failed'); // 判为播报回声，等同识别无效
      this.recognizing = false;
      this.emit('asrFinal', '');
      this.setPhase('listening');
      void this.streamingAsr?.finish().catch(() => undefined);
      void this.openAsrTurn();
      this.scheduleIdleExit();
      return;
    }
    this.streamPartial = '';
    // VAD 静音路径定稿：清掉 ASR 静默兜底定时器，防止稍后二次定稿
    if (this.asrSilenceTimer) { clearTimeout(this.asrSilenceTimer); this.asrSilenceTimer = null; }
    // 防重：ASR 静默兜底可能已提交同一句，锁住则不再二次提交
    if (this.textSubmitted) return;
    this.textSubmitted = true;
    this.emit('asrFinal', text); // 显示识别到的文字
    // 定稿后清 VAD 缓冲/计时 + 复位 speechActive：本轮音频已全部提交，残留状态不该带进下一轮
    this.components.vad.reset?.();
    this.speechActive = false;
    // 定稿：结束在途 task（finish 幂等），不关连接；进 LLM。下一轮由 completeAnswer 开新 task。
    void this.streamingAsr?.finish().catch(() => undefined);
    this.answeringActive = true;
    void this.processText(text); // 直接进 LLM
    this.currentIsBargeIn = false;
    return;
  }

  /**
   * 授权成功后的自动续问：用同一个问题重走 LLM→TTS 正流程，不重复 push history。
   * expectedTurnId 是发起授权那轮的 generation；若期间用户说话/打断导致 generation 变化则丢弃。
   */
  async askQuestion(text: string, _expectedTurnId: number): Promise<void> {
    // 授权成功续问：不再严格校验 turnId。
    // 之前用 generation 相等判断「期间没被打断」，但 ASR 静默兜底定时器也会 ++generation，
    // 导致授权期间 generation 必然变化 → 续问总被丢弃。用户完成授权就是明确要续问。
    if (this.disposed || !text.trim()) return;
    await this.submitQuestion(text);
  }

  /**
   * 外部文本输入走正流程（追问按钮 / 授权续问共用）：
   * 打断当前流程 → 显示问题 → LLM→TTS。不校验 turnId（调用方自己决定有效性）。
   */
  async submitQuestion(text: string): Promise<void> {
    if (this.disposed || !text.trim()) return;
    if (this.isMainFlowRunning()) await this.interrupt();
    this.answeringActive = true; // processText 不设；与正常识别成功出栈一致
    this.emit('asrFinal', text);
    void this.processText(text, true);
  }

  /** 出队后的正流程：LLM 生成 → TTS 播报。新流程与插话出队共用。 */
  private async processText(text: string, skipHistoryPush = false): Promise<void> {
    const { aiHandler, llm } = this.components;
    const retries = config.retryTimes ?? 2;
    const gen = ++this.generation; // 本轮标识；超时/失败后旧回调失效
    this.pendingAssistantText = '';
    this.setPhase('thinking');

    if (!skipHistoryPush) {
      this.history.push({ role: 'user', content: text });
      void sqlite.appendMessage(this.id, 'user', text); // 历史对话持久化（失败不影响对话）
    }
    this.abortController = new AbortController();
    const signal = this.abortController.signal;

    let buffer = '';
    this.ttsFirstSegmentDone = false; // 新一轮：重置首段标记
    const onToken = (token: string) => {
      if (gen !== this.generation || this.phase === 'idle') return; // 结果已出/超时：丢弃迟到回调
      this.llmStreamActive = true; // 流式生成中：TTS 队列暂时空不算播完
      buffer += token;
      if (this.phase === 'thinking') this.setPhase('answering'); // 首次吐字 → answering 阶段
      this.emit('llmDelta', token);
      if (!this.config.splitSentences || this._sentenceFromHandler) return;
      // 标点优先：有完整句（标点）就按标点切；没有且满5字才切首段让首播快。
      const { ready, remaining } = splitIntoSentences(buffer);
      if (ready.length > 0) {
        // 标点切分成功（含不足5字的完整句，如「好的。」），整句播
        for (const sentence of ready) this.speak(sentence);
        buffer = remaining;
        this.ttsFirstSegmentDone = true;
      } else if (!this.ttsFirstSegmentDone && [...buffer].length >= VoiceSession.TTS_FIRST_CHARS) {
        // 还没遇到标点、已满5字：切5字让首播快，剩余继续攒。
        // 切点避开数字/小数点内部（否则「7.9」被切成「7.」+「9」会读错）
        const chars = [...buffer];
        const cut = firstSegmentCut(chars, VoiceSession.TTS_FIRST_CHARS);
        this.speak(chars.slice(0, cut).join(''));
        buffer = chars.slice(cut).join('');
        this.ttsFirstSegmentDone = true;
      }
      // 否则（无标点且<5字）：继续攒，不动 buffer
    };

    // 「让我想想」慢提示：完成识别 → 开始吐字（LLM 第一次 llmDelta 时停）
    this.startLlmSlow();
    try {
      this.emit('llmStart');
      if (!aiHandler && !llm) throw new Error('AI gateway not ready');

      // ── LLM：外层超时兜底 + 失败安抚（语音） ──
      // 不重试：超时后底层重试 2 次（每次 45s + 退避）会让用户干等 2 分钟，
      // 且重试的回复会迟到造成重复播报/历史重复。外层已有时速兜底，快速失败即可。
      let reply: string;
      const llmPromise = withRetry(
        () => aiHandler
          ? this.runAiHandler(text, onToken, signal, gen)
          : llm!.generate(text, onToken, signal),
        {
          // 服务端偶发 502/500：请求未收到任何数据，重试一次安全；
          // AbortError/TimeoutError 不重试（避免干等 2×45s、重复播报）
          retries: 1,
          shouldRetry: (e) => /^LLM API 5\d\d$/.test(e.message),
          onAttempt: (n, e) => this.emit('error', undefined, { error: e, phase: 'llm', attempt: n }),
        },
      );
      try {
        const timeoutMs = getLlmConfig().llmTimeoutMs;
        reply = await Promise.race([
          llmPromise,
          new Promise<string>((_, rej) => setTimeout(() => {
            const e = new Error('LLM timeout');
            e.name = 'TimeoutError';
            rej(e);
          }, timeoutMs)),
        ]);
      } catch (e) {
        console.error('[Z2LLM] name=', (e as Error).name, 'msg=', (e as Error).message?.slice(0, 180), 'text=', text.slice(0, 16));
        if ((e as Error).name === 'AbortError') throw e;
        // 超时或失败：标记本轮作废，丢弃迟到回调；中止底层请求；清掉慢提示（结果已出不再安抚）
        this.generation++;
        if (this.abortController && !this.abortController.signal.aborted) {
          this.abortController.abort();
        }
        // LLM 超时/失败/返回空统一提示：同一句安抚文案（语音 + 界面红字）
        this.emit('error', undefined, { error: new Error(t('soothe.llm')), phase: 'llm' });
        // 出错语音提示可关（默认开）：UI 红字错误始终显示，这里只控 TTS 播报。
        // 先播提示，不等数据抢救，让用户第一时间知道超时。
        if (getLlmConfig().errorPromptEnabled) this.playPrompt('soothe.llm', undefined, 'llm.failed');
        // 等底层把 abort 前抢救到的剩余数据吐完（queue 异步消费），再读完整文本存历史。
        // 最多等 1.5s，避免底层卡住时拖延。
        await Promise.race([
          llmPromise.catch(() => ''),
          new Promise<void>(r => setTimeout(r, 1500)),
        ]);
        // 记录超时到历史：完整数据合并存一条，标记超时（payload 若有也一起存，可查看数据详情）
        const partial = this.pendingAssistantText.trim();
        await sqlite.appendMessage(
          this.id, 'assistant', partial || t('history.timeout'),
          JSON.stringify({ type: 'timeout', partial: !!partial, media: this.pendingMediaPayload ? JSON.parse(this.pendingMediaPayload) : null }),
        );
        this.pendingMediaPayload = null;
        this.endRoundOnError();
        return;
      }

      if (!this._sentenceFromHandler) {
        if (buffer.trim()) this.speak(buffer);
        if (reply && reply !== text) {
          this.emit('llmDelta', reply);
          this.speak(reply);
        }
      }
      this.currentReply = reply; // 记住本轮播报文本，用于过滤播报声被识别成插话
      this.llmStreamActive = false; // 吐字结束：后续 TTS 队列空即可收尾
      console.log('[TTS-DIAG] llm-done', 'replyLen=' + reply.length, 'qEmpty=' + isTtsQueueEmpty(), 'phase=' + this.phase);
      // 若最后几句已在 200ms debounce 期间被门控挡掉、且队列已空，这里主动收尾
      if (isTtsQueueEmpty() && this.phase === 'answering') this.notifySpeechDone(true);
      this.emit('llmDone', reply);
      this.history.push({ role: 'assistant', content: reply });
      // 合并存一条：优先用逐句累积的完整文本（避免被 emit 截断的 reply 缺字），连同本轮 payload
      const finalText = this.pendingAssistantText.trim() || reply;
      await sqlite.appendMessage(this.id, 'assistant', finalText, this.pendingMediaPayload ?? undefined);
      this.pendingMediaPayload = null;

      // ── TTS 播报：保持 playAndRecord（麦克风始终开，KWS 可检测「你好小熊」打断）──
      // 播报声不被识别由 TTS 回调的 ducking 门控保证，不依赖 AEC。
      try {
        await configureAudioSession({ category: 'playAndRecord', activate: true });
      } catch { /* ignore */ }
      this.setPhase('answering');
      this.cancelIdleTimers(); // 播报期间不安排「还在吗/退下」
      // 插话开关开启才启用插话模式：VAD 提高阈值、多帧确认，过滤 TTS 残留回声
      if (isBargeInEnabled()) this.components.vad.setBargeInMode?.(true);
      // 播报开始（已出声）→ 停止「让我想想」慢提示，避免边播边提示。
      // LLM 生成 + TTS 合成等待期仍算思考、时间累加，直到这里才停。
      this.stopThinkingSlow();
      this.emit('ttsStart', reply);
      try {
        // enqueue 在真实实现中应等待播完；这里 try 包裹捕获启动失败
        await withRetry(async () => { /* 播报由 onAudioChunk 事件驱动，留接口 */ }, { retries });
        // watchdog：距最后一段播完超过 ttsTimeoutMs 才算卡死；每段播完会重置
        this.feedTtsWatchdog();
    } finally {
      this.llmStreamActive = false; // 异常/中断兜底，避免播报完成回调被永久门控
      /* 统一思考慢提示在 notifySpeechDone 时才停，播报期间继续累加 */
    }
      // 播报期间的音频门控统一由 TTS 回调（notifyTtsStart→ducking）处理，
      // 不再用 paused——paused 设置太晚（LLM 按句播放时就已出声），会漏掉播报声。
    } catch (err) {
      console.error('[Z2] name=', (err as Error).name, 'msg=', (err as Error).message?.slice(0, 150), 'text=', text.slice(0, 12));
      if ((err as Error).name !== 'AbortError') {
        this.emit('error', undefined, { error: err as Error });
      }
      this.endRoundOnError();
    } finally {
      // 统一思考慢提示不在此时停：播报阶段仍属「思考中」，时间继续累加，直到 notifySpeechDone
      this.abortController = null;
      this.recognizing = false; // 识别流程结束（回答流程由 answeringActive 接管或已结束）
    }
  }

  private async runAiHandler(
    text: string,
    onToken: (t: string) => void,
    signal: AbortSignal,
    turnId: number,
  ): Promise<string> {
    const handler = this.components.aiHandler!;
    const ctx: AiContext = {
      sessionId: this.id,
      turnId,
      history: this.history,
      signal,
      emit: (e: VoiceEvent) => {
        // LLM 第一次吐字：停「让我想想」，启「马上说给你听」（开始吐字→开始播报）
        if (e.type === 'llmDelta') this.stopLlmSlow();
        this.listeners.forEach(cb => cb(e));
      },
      // 工具由 Agent 直接调 toolkit 里的 tool.call()（见 RnAiHandler 的 createLocalToolkit），
      // 这个回调是 AiHandler 类型占位，正常不会被调用。
      callTool: async () => { throw new Error('Tool execution not available on RN'); },
      // 网关按句回调：立即送原生 TTS 播放（边生成边合成，不等网关攒完整句）
      onSentence: (sentence: string) => {
        this._sentenceFromHandler = true;
        this.pendingAssistantText += sentence; // 累积，结束时合并存一条（不逐句存）
        this.speak(sentence);
      },
    };
    this._sentenceFromHandler = false;

    const result = handler(text, ctx);
    if (Symbol.asyncIterator in Object(result)) {
      let full = '';
      for await (const chunk of result as AsyncGenerator<string, string, unknown>) {
        full += chunk;
        onToken(chunk);
      }
      return full;
    }
    return (await (result as unknown as Promise<string>)) ?? '';
  }

  /** TTS 播报结束回调：释放播放会话，回到监听态等待下一句（连续对话，无需重新唤醒） */
  /** 喂 TTS 看门狗：每段播完后重置计时，多段串行播报不会误超时 */
  private feedTtsWatchdog(): void {
    if (this.ttsWatchdog) clearTimeout(this.ttsWatchdog);
    const ttsTimeoutMs = config.ttsTimeoutMs ?? 20000;
    const arm = () => {
      this.ttsWatchdog = setTimeout(() => {
        if (this.phase !== 'answering') return;
        // LLM 还在流式吐字：句与句之间 TTS 队列会暂时空（下一段还没 enqueue），
        // 此时 stop() 会 epoch++ 作废后续所有段——文字继续显示却再也不播，就是「中途断了」。
        // 生成期间一律不算卡死，重新喂狗。
        console.log('[TTS-DIAG] watchdog-fire', 'audio=' + isAudioPlaying(), 'qEmpty=' + isTtsQueueEmpty(), 'llm=' + this.llmStreamActive, 'phase=' + this.phase);
        if (this.llmStreamActive) { arm(); return; }
        // 还在播声音、或还有段在途（慢合成）→ 不是卡死，重新喂狗，不要 stop 掐掉播报
        if (isAudioPlaying() || !isTtsQueueEmpty()) { arm(); return; }
        // LLM 已结束、队列空且没声音但 phase 还卡 answering = 真卡死，兜底清理
        console.log('[TTS-DIAG] watchdog-KILL');
        void this.components.tts.stop();
        this.notifySpeechDone(false);
      }, ttsTimeoutMs);
    };
    arm();
  }

  notifySpeechDone(emitEnd = true): void {
    console.log('[TTS-DIAG] speechDone', 'emitEnd=' + emitEnd, 'qEmpty=' + isTtsQueueEmpty(), 'audio=' + isAudioPlaying(), 'phase=' + this.phase);
    this.answeringActive = false; // 回答流程结束，之后才允许「还在吗/退下」
    if (this.ttsWatchdog) { clearTimeout(this.ttsWatchdog); this.ttsWatchdog = null; }
    // 播报结束时尾音仍在空气中：延长静默窗 + 延迟清除比对基准，避免把自己的声音识别成用户指令
    this.setDucking(true, this.config.echoGuardMs);
    if (this.echoClearTimer) clearTimeout(this.echoClearTimer);
    this.echoClearTimer = setTimeout(() => { this.currentReply = ''; this.echoClearTimer = null; }, this.config.echoGuardMs);
    this.stopThinkingSlow(); // 播报真正结束，停止累加的「思考中」慢提示
    this.components.vad.setBargeInMode?.(false); // 退出插话模式，恢复常规 VAD 灵敏度
    this.paused = false;
    // 不 deactivate 音频会话：麦克风采集/KWS 需要全程保持 active，
    // 每轮播报结束就关会话会导致之后唤不醒、识别不了。
    // 播报超时跳过时不清定稿队列，保留「我说」内容；正常播完才出队
    if (emitEnd) this.emit('ttsEnd');
    // 播报结束 → 回答流程完成，统一由 completeAnswer 监督出栈/回听态
    this.completeAnswer();
  }

  /**
   * 回答流程完成（播报成功/失败/LLM 异常都收口到这里）：
   * 唯一监督出栈的地方——有排队的插话则出栈升级为正流程，否则回听态。
   */
  private completeAnswer(): void {
    this.answeringActive = false;
    if (this.answerGuardTimer) { clearTimeout(this.answerGuardTimer); this.answerGuardTimer = null; }
    if (this.disposed) return;
    // 进入短暂但可观察的完成态（answerDone 用 ttsStatus done/failed 表达成功/失败）
    this.setPhase('done');
    this.emit('answerDone');
    // 完成后才出栈/回听态；留一点时间让完成态可见
    const gen = this.generation;
    setTimeout(() => {
      if (this.disposed || gen !== this.generation) return; // 期间被新流程打断则放弃
      // 不要排队：完成态到点直接回听态，不出栈
      try { void configureAudioSession({ category: 'playAndRecord', activate: true }); } catch { /* ignore */ }
      this.setAsrState('collecting'); // 播报完回听态：不是「识别中」，是「采集中」
      this.recognizing = false; // 保险：识别在途标记必须清，否则 canPrompt() 永远 false →「还在吗」不计时
      this.textSubmitted = false; // 回答完成回到听态：解除提交锁，准备下一句
      this.setPhase('listening');
      void this.openAsrTurn(); // 回听态开新 task（复用连接），准备下一句
      this.emit('listening');
      this.scheduleIdleExit();
    }, 400);
  }

  async stop(): Promise<void> {
    this.disposed = true;
    this.cancelIdleTimers();
    await this.interrupt();
    this.offAudioInterrupt?.();
    this.offAudioInterrupt = null;
    this.offPromptTts?.();
    this.offPromptTts = null;
    await releaseAudioSession();
    await this.components.kws.stop();
    await this.components.vad.stop();
  }
}
