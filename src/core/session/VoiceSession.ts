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
} from '../voice/types';
import { DEFAULT_SESSION_CONFIG } from '../voice/types';
import { t } from '../i18n';
import { config } from '../../config';
import { withRetry } from '../utils/retry';
import { splitIntoSentences } from '../voice/modelPaths';
import { SystemTts, isSystemTtsReady } from '../voice/adapters/ttsAdapters';
import { getWakeConfig } from './wakeConfig';
import { isAecEnabled } from '../aecConfig';
import { getLlmConfig } from '../llmConfig';
import { getVadConfig } from '../vadConfig';
import { StreamingAsr } from '../voice/adapters/streamingAsr';
import { setTtsPlaybackCallbacks } from '../voice/adapters/ttsAdapters';
import { playSootheSound, isSootheSoundReady, type SootheSoundKey } from '../audio/sootheSounds';
import {
  configureAudioSession,
  releaseAudioSession,
  onAudioInterrupted,
} from '../audio/audioSession';

type Phase = 'preparing' | 'idle' | 'wake' | 'listening' | 'thinking' | 'speaking';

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
  private streamPartial = '';   // 当前流式识别草稿
  private currentReply = '';    // 当前播报文本：用于过滤「播报声被识别成插话」的回声
  private lastAsrErrorPromptAt = 0; // ASR 错误语音提示节流（避免重连刷屏时反复播）

  /**
   * 判断识别文字是否是「播报声回声」：与当前播报文本高度相似则丢弃。
   * 麦克风用 AudioQueue 采集、无系统 AEC，播报声会混入，靠文本相似度兜底。
   */
  private isPlaybackEcho(text: string): boolean {
    const reply = this.currentReply.trim();
    if (!reply) return false;
    const clean = (s: string) => s.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').toLowerCase();
    const a = clean(text), b = clean(reply);
    if (!a || !b) return false;
    // 一方是另一方的子串，或字符重合率 > 0.7 → 判为回声
    if (b.includes(a) || a.includes(b)) return true;
    const setB = new Set(b);
    let match = 0;
    for (const ch of a) if (setB.has(ch)) match++;
    return match / a.length > 0.7;
  }
  /**
   * 两段慢提示：
   * - llmSlow：「让我想想」——完成识别 → 开始吐字
   * - ttsSlow：「马上说给你听」——开始吐字 → 开始播报
   */
  private llmSlowCancel: (() => void) | null = null;
  private ttsSlowCancel: (() => void) | null = null;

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
  }

  /** LLM 开始吐字后启动：等播报开始 */
  private startTtsSlow(): void {
    this.stopTtsSlow();
    this.ttsSlowCancel = this.slowPrompt('soothe.slow.tts', config.slowPromptMs?.tts, 'slow.tts');
  }
  private stopTtsSlow(): void {
    this.ttsSlowCancel?.();
    this.ttsSlowCancel = null;
  }

  /** 停止所有慢提示（打断/报错/播报结束时） */
  private stopThinkingSlow(): void {
    this.stopLlmSlow();
    this.stopTtsSlow();
  }

  /** ASR 失败提示：一轮只播一次（10s 节流），连接错误与识别失败共用，避免播多遍 */
  private promptAsrFailure(): void {
    // VAD 设置可关闭识别失败提示（默认开）
    if (!getVadConfig().failurePromptEnabled) return;
    const now = Date.now();
    if (now - this.lastAsrErrorPromptAt < 10000) return;
    this.lastAsrErrorPromptAt = now;
    this.prompt('soothe.asr', undefined, 'asr.failed');
  }

  /** ASR/LLM 报错时结束本轮：回到 idle 并发 ttsEnd 让界面清空定稿队列、恢复待唤醒 */
  private endRoundOnError(): void {
    this.stopThinkingSlow();
    this.setPhase('idle');
    this.streamPartial = '';
    this.emit('ttsEnd');
  }
  /** 播报「我在」等提示音期间门控 VAD，避免把自己的声音当成用户指令定稿 */
  private ducking = false;
  private duckTimer: ReturnType<typeof setTimeout> | null = null;

  /** 开启门控并在 durationMs 后自动解除（durationMs<=0 表示不自动解除） */
  private setDucking(on: boolean, durationMs = 0): void {
    if (this.duckTimer) { clearTimeout(this.duckTimer); this.duckTimer = null; }
    this.ducking = on;
    if (on && durationMs > 0) {
      this.duckTimer = setTimeout(() => { this.ducking = false; this.duckTimer = null; }, durationMs);
    }
  }
  private offAudioInterrupt: (() => void) | null = null;
  private _sentenceFromHandler = false;
  private ttsWatchdog: ReturnType<typeof setTimeout> | null = null;
  /** 唤醒后无响应计时器：先问「还在吗」，再无响应则自动退下 */
  private idleTimers: ReturnType<typeof setTimeout>[] = [];
  /** 每轮对话递增；超时/失败后旧请求迟到的回调（onToken/onSentence）据此丢弃 */
  private generation = 0;
  /** 用户是否正在说话（VAD 语音区间内）：退下计时只在「正在听且未识别」时生效 */
  private speechActive = false;

  constructor(
    private readonly components: VoiceComponents,
    private readonly config: VoiceSessionConfig = DEFAULT_SESSION_CONFIG,
  ) {
    this.id = `vs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    // TTS 真正出声时：停慢提示 + 门控 VAD/ASR（播报声不被识别）；播完结束 speaking 态
    setTtsPlaybackCallbacks(
      () => { this.stopThinkingSlow(); this.setDucking(true); },
      () => this.notifySpeechDone(true), // ducking 在整个播报结束（notifySpeechDone）时统一解除
      () => this.feedTtsWatchdog(), // 每段播完喂看门狗，多段串行不会误超时
    );
  }

  onEvent(cb: VoiceEventListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(type: VoiceEvent['type'], text?: string, metadata?: Record<string, unknown>): void {
    const event: VoiceEvent = {
      type, sessionId: this.id, timestamp: Date.now(), text, metadata,
    };
    this.listeners.forEach(cb => cb(event));
  }

  private setPhase(p: Phase): void { this.phase = p; }

  get currentPhase(): Phase { return this.phase; }

  /** 启动常驻链路：KWS 一直跑，VAD/ASR 由唤醒触发 */
  async start(): Promise<void> {
    const { kws, vad, asr, llm, tts } = this.components;
    void llm; void tts; void asr;
    // KWS 是本地核心能力：启动失败要明确报错（不静默降级成"永远唤不醒"），
    // 但仍继续启动 VAD，让 push-to-talk（按键说话）可用。
    try {
      await kws.start();
      kws.onKeywordDetected(async keyword => {
        if (this.disposed) return;
        // 任何阶段检测到唤醒词，都先彻底清理：
        // 唤醒词音频绝不能被 ASR 识别后送进 LLM（generation++ 作废进行中的识别/LLM）。
        this.generation++;
        this.abortController?.abort();
        this.components.vad.setBargeInMode?.(false); // 清空 VAD 缓冲语音段
        this.speechActive = false;
        this.streamingAsr?.close();                   // 丢弃 ASR 缓冲音频
        this.streamingAsr = null;
        // 终止一切：停 TTS（作废合成/播放队列 + 停止当前播放）
        void this.components.tts.stop();
        // 播报/思考中还要停掉播报状态与慢提示
        if (this.phase === 'speaking' || this.phase === 'thinking') {
          await this.interrupt();
        }
        this.emit('wake', keyword);
        await this.beginListening();
      });
    } catch (err) {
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
      this.cancelIdleTimers();
      // 每轮说话都确保有流式 ASR 连接：上一轮 finish 后会关闭，这里重建，
      // 否则第二轮音频推不进 WS、只能走会报错的 HTTP 回退。
      this.ensureStreamingAsr();
      this.emit('speechStart');
    });
    vad.onSpeechEnd(async segment => {
      if (this.disposed) return;
      this.speechActive = false;
      if (this.phase === 'listening') {
        await this.handleUtterance(segment);
      } else if (this.phase === 'thinking' || this.phase === 'speaking') {
        // 插话只在 AEC 开启时处理：AEC 关闭时播报期间的音频（含回声）一律忽略
        if (this.ducking) return; // 播报门控中：这段是播报声/残留，不是用户插话
        if (isAecEnabled()) await this.handleBargeIn(segment);
      }
    });

    this.setPhase('idle');
    this.emit('ready'); // 准备完成 → 界面进入待唤醒
    void asr;
  }

  /** 按键说话：跳过 KWS，直接进入监听 */
  async pushToTalk(): Promise<void> {
    // 唤醒/监听中再点 → 退下；其余情况（idle）→ 进入监听
    if (this.phase === 'wake' || this.phase === 'listening' || this.phase === 'speaking') {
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
    if (this.streamingAsr) return; // 已建且未关闭（正在接收）
    if (!config.asr.api) return;
    this.cancelAsrReconnect();
    const sasr = new StreamingAsr(config.asr.api);
    this.streamingAsr = sasr;
    void sasr.open({
      onPartial: (text, isFinal) => {
        this.streamPartial = text;
        // isFinal 由 handleUtterance 统一 emit asrFinal 并入队，避免重复入队
        if (!isFinal) this.emit('asrPartial', text);
      },
      onError: (e) => {
        this.emit('error', undefined, { error: e, phase: 'asr-ws' });
        // 识别过程中 ASR 不可用：播一次「没听清，请再说一遍」MP3 提示
        this.promptAsrFailure();
      },
    }).then(() => {
      // 连上了：停掉后台重连
      this.cancelAsrReconnect();
    }).catch(() => {
      if (this.streamingAsr === sasr) this.streamingAsr = null;
      // base_url 不可用：后台定时重试，网络恢复后自动连上（不刷屏报错，静默进行）
      this.scheduleAsrReconnect();
    });
  }

  /** 建连失败后：每 3 秒静默重连一次，直到成功或会话结束 */
  private scheduleAsrReconnect(): void {
    if (this.disposed || this.asrReconnectTimer) return;
    this.asrReconnectTimer = setTimeout(() => {
      this.asrReconnectTimer = null;
      if (this.disposed) return;
      // 仅在没有可用连接时才重试；speaking 时不建连，避免与播报抢资源
      if (!this.streamingAsr && this.phase !== 'speaking') this.ensureStreamingAsr();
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
    this.streamPartial = '';
    // 唤醒时刻强制重建 ASR 连接：丢弃唤醒词期间已缓冲的音频，
    // 否则「你好小熊」会被 ASR 识别后送进 LLM。
    this.streamingAsr?.close();
    this.streamingAsr = null;
    this.ensureStreamingAsr();
    this.setPhase('listening');
    this.emit('listening');
    // 播「我在」期间门控 VAD/KWS：避免自己的声音被当成用户指令定稿。
    // 流式 ASR 仍持续收音频，用户紧接着说的话会实时出现在草稿区。
    if (config.voicePrompts !== false) {
      // 播「我在」门控 VAD/KWS，带 3s 超时保险（播放回调丢失也能解除）
      this.setDucking(true, 3000);
      void playSootheSound('wake.ack')
        .catch(() => undefined)
        .finally(() => { this.setDucking(false); });
    }
    this.scheduleIdleExit();
  }

  /** 音频馈入：由麦克风 PCM 流调用；播报期间可选暂停 VAD/ASR，但 KWS 始终工作以支持唤醒词打断 */
  feedAudio(pcm: Int16Array): void {
    if (this.disposed) return;
    // KWS 始终喂：播报期间喊「你好小熊」要能打断（系统 AEC 消除回声 + 唤醒词阈值防误触）
    this.components.kws.feedAudio(pcm);
    // paused 只停 VAD/ASR（AEC 关闭时播报暂停采集），不影响 KWS
    if (this.paused) return;
    // 提示音门控（ducking）与播报阶段（speaking）一律不喂 VAD/ASR：
    // 系统 AEC 无法 100% 消除播报声，只要喂进去就可能被识别成文字（反复出 bug）。
    // 彻底杜绝：speaking 期间不采集。KWS 始终喂，唤醒词打断不受影响。
    if (this.ducking || this.phase === 'speaking') return;
    // 流式 ASR：listening 时把 PCM 逐帧推给 WS（边说边传，WAV 头由内部处理）
    if (this.phase === 'listening' && this.streamingAsr) {
      this.streamingAsr.feed(pcm);
    }
    // speaking 已在上面排除（不喂 VAD，杜绝播报声被识别）；这里只喂 listening/thinking
    if (this.phase === 'listening' || this.phase === 'thinking') {
      this.components.vad.feedAudio(pcm);
    }
  }

  /** 取消唤醒后的「还在吗/自动退下」计时器 */
  private cancelIdleTimers(): void {
    this.idleTimers.forEach(t => clearTimeout(t));
    this.idleTimers = [];
  }

  /** 唤醒后安排：先问「还在吗」，再无响应则自动退下 */
  private scheduleIdleExit(): void {
    this.cancelIdleTimers();
    const { promptMs, exitMs } = getWakeConfig();
    // 第一段静音 promptMs → 播「还在吗」
    // 兜底：只在「正在听 + 没在识别 + 没在播报门控」时才提示，其它状态一律不算
    const canPrompt = () => this.phase === 'listening' && !this.speechActive && !this.ducking;
    this.idleTimers.push(setTimeout(() => {
      if (this.disposed || !canPrompt()) return;
      // 播报期间门控 VAD，避免自己的声音触发 speechStart 取消退下计时
      this.setDucking(true, 1500);
      this.prompt('wake.stillThere');
      // 第二段静音 exitMs → 自动退下
      this.idleTimers.push(setTimeout(() => {
        if (this.disposed || !canPrompt()) return;
        this.setDucking(true);
        this.prompt('wake.bye');
        this.interrupt();
      }, exitMs));
    }, promptMs));
  }

  /** 打断：停止 TTS 与 LLM 生成，回到可唤醒状态 */
  async interrupt(): Promise<void> {
    this.cancelIdleTimers();
    this.stopThinkingSlow(); // 打断即停止思考慢提示
    this.generation++; // 打断即作废当前轮，迟到结果不播报
    this.abortController?.abort();
    if (this.ttsWatchdog) { clearTimeout(this.ttsWatchdog); this.ttsWatchdog = null; }
    this.paused = false;
    this.setDucking(false);
    this.components.vad.setBargeInMode?.(false);
    this.cancelAsrReconnect();
    this.streamingAsr?.close();
    this.streamingAsr = null;
    this.streamPartial = '';
    this.currentReply = '';
    // 先同步回到 idle 并通知（点击立即响应，不被异步清理卡住）
    this.setPhase('idle');
    this.emit('bargeIn');
    // 异步清理放后台，不阻塞状态切换
    void Promise.all([
      this.components.tts.stop(),
      releaseAudioSession(),
    ]).catch(() => {});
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
      // 主 TTS 故障：切系统 TTS（不依赖远程 API/网络）
      if (isSystemTtsReady()) {
        void new SystemTts().enqueue(text).catch(() => {
          // 系统 TTS 也故障：切静态 MP3（本地打包，最可靠）
          if (soundKey && isSootheSoundReady(soundKey)) {
            void playSootheSound(soundKey).catch(() => undefined);
          }
        });
        return;
      }
      // 无系统 TTS：直接切静态 MP3
      if (soundKey && isSootheSoundReady(soundKey)) {
        void playSootheSound(soundKey).catch(() => undefined);
      }
      // 都没有则无声，文字已在上层 emit
    });
  }

  /** 语音/文字双通道提示：不看屏幕时也能感知状态（开车/闭眼/盲用） */
  private prompt(key: string, params?: Record<string, string>, soundKey?: SootheSoundKey): void {
    const text = t(key, params);
    // 唤醒问候/告别：直接播预录制 MP3（"小熊"voice），不走 TTS 合成、不往对话卡片塞文字
    const mp3Key = (key === 'wake.ack' || key === 'wake.stillThere' || key === 'wake.bye') ? key as SootheSoundKey : soundKey;
    // 必须用 MP3 播报（不用系统 TTS 合成）
    if (mp3Key && isSootheSoundReady(mp3Key)) {
      // 唤醒提示音播完保持 listening（等用户说话），不发 ttsEnd（否则界面会退回待唤醒）
      void playSootheSound(mp3Key).catch(() => { /* 播报失败不中断会话 */ });
      return; // 关键：MP3 播报后不再走系统 TTS，也不显示文字
    }
    this.emit('llmDelta', text);
    this.speakWithFallback(text, soundKey);
  }

  /** TTS 安全播报：失败重试 + 全失败时兜底文字/系统提示（语音安抚不能靠坏掉的 TTS） */
  private safeSpeak(text: string): void {
    const { tts } = this.components;
    void withRetry(() => tts.enqueue(text), {
      retries: config.retryTimes ?? 2,
      onAttempt: (n, e) => this.emit('error', undefined, { error: e, phase: 'tts', attempt: n }),
    }).catch((e: Error) => {
      this.emit('error', undefined, { error: e, phase: 'tts' });
      // TTS 自身失败，无法语音安抚；UI 显示兜底文字（soothe.tts）
      this.emit('llmDelta', t('soothe.tts', { text }));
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
        this.prompt(key, undefined, soundKey);
        count++;
        schedule(Math.min(delay * 2, cap)); // 指数递增，到 cap 封顶
      }, delay);
    };
    schedule(ms);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }

  /** 插话：识别并显示文字，不打断当前思考/播报、不入定稿队列 */
  private async handleBargeIn(audio: Int16Array): Promise<void> {
    if (!config.asr.api) return;
    // 过滤 <300ms 的短段（TTS 尾音/残留回声），避免误触发
    if (audio.length < 16000 * 0.3) return;
    try {
      const sasr = new StreamingAsr(config.asr.api);
      const text = (await sasr.transcribeSegment(audio)).trim();
      // 过滤播报声回声：识别文本与正在播报的内容高度相似 → 是小熊自己的声音，丢弃
      if (!text || this.isPlaybackEcho(text)) return;
      // 独立事件通道：入队会破坏当前轮队列消费（插话没有对应 ttsEnd 出队）
      this.emit('bargeInText', text);
    } catch (e) {
      this.emit('error', undefined, { error: e as Error, phase: 'asr-bargein' });
    }
  }

  private async handleUtterance(audio: Int16Array): Promise<void> {
    const { asr, aiHandler, llm, tts } = this.components;
    const retries = config.retryTimes ?? 2;
    const gen = ++this.generation; // 本轮标识；超时/失败后旧回调失效

    // ── ASR：优先用流式 WS 定稿（边说边传）；WS 无结果才回退 HTTP 整段识别 ──
    const clearAsrSlow = this.slowPrompt('soothe.slow.asr', config.slowPromptMs?.asr, 'slow.asr');
    let text = '';
    try {
      if (this.streamingAsr) text = (await this.streamingAsr.finish()).trim();
      if (!text) {
        text = await Promise.race([
          withRetry(() => asr.transcribe(audio), {
            retries,
            onAttempt: (n, e) => this.emit('error', undefined, { error: e, phase: 'asr', attempt: n }),
          }),
          new Promise<string>((_, rej) => setTimeout(() => {
            const e = new Error(t('error.asrTimeout'));
            e.name = 'TimeoutError';
            rej(e);
          }, config.asrTimeoutMs ?? 10000)),
        ]);
      }
    } catch (e) {
      clearAsrSlow();
      this.generation++;
      this.emit('error', undefined, { error: e as Error, phase: 'asr' });
      this.promptAsrFailure(); // 语音安抚：没听清，请再说一遍（与连接错误共用节流，一轮只播一次）
      this.endRoundOnError();
      return;
    } finally {
      clearAsrSlow();
      this.streamingAsr?.close();
      this.streamingAsr = null;
    }
    // 去掉残留的唤醒词（唤醒后立即说话时，唤醒词音频常被 ASR 一起识别）：
    // 支持开头及任意位置的「你好小熊/你好 小熊/小熊/你好」，兼容空格与标点分隔。
    text = text
      .replace(/^(你好\s*小熊|小熊|你好)[，,。！!\s]*/, '')
      .replace(/(你好\s*小熊)[，,。！!\s]*/g, '')
      .trim();
    if (!text.trim()) { this.setPhase('idle'); return; }
    this.streamPartial = '';
    this.emit('asrFinal', text);
    this.setPhase('thinking'); // ASR 完成 → 进入思考

    this.history.push({ role: 'user', content: text });
    this.abortController = new AbortController();
    const signal = this.abortController.signal;

    let buffer = '';
    const onToken = (token: string) => {
      if (gen !== this.generation || this.phase === 'idle') return; // 结果已出/超时：丢弃迟到回调
      buffer += token;
      this.emit('llmDelta', token);
      if (!this.config.splitSentences || this._sentenceFromHandler) return;
      const { ready, remaining } = splitIntoSentences(buffer);
      for (const sentence of ready) void tts.enqueue(sentence);
      buffer = remaining;
    };

    // 「让我想想」慢提示：完成识别 → 开始吐字（LLM 第一次 llmDelta 时停）
    this.startLlmSlow();
    try {
      this.emit('llmStart');
      if (!aiHandler && !llm) throw new Error(t('error.gatewayNotReady'));

      // ── LLM：超时(默认12s) + 重试 + 失败安抚（语音） ──
      // 不能等底层 30s 默认超时：超过阈值即判失败安抚，不让用户干等
      let reply: string;
      try {
        const timeoutMs = getLlmConfig().llmTimeoutMs;
        reply = await Promise.race([
          withRetry(
            () => aiHandler
              ? this.runAiHandler(text, onToken, signal)
              : llm!.generate(text, onToken, signal),
            {
              retries,
              onAttempt: (n, e) => this.emit('error', undefined, { error: e, phase: 'llm', attempt: n }),
            },
          ),
          new Promise<string>((_, rej) => setTimeout(() => {
            const e = new Error(t('error.llmTimeout'));
            e.name = 'TimeoutError';
            rej(e);
          }, timeoutMs)),
        ]);
      } catch (e) {
        if ((e as Error).name === 'AbortError') throw e;
        // 超时或失败：标记本轮作废，丢弃迟到回调；中止底层请求；清掉慢提示（结果已出不再安抚）
        this.generation++;
        if (this.abortController && !this.abortController.signal.aborted) {
          this.abortController.abort();
        }
        // LLM 超时/失败/返回空统一提示：同一句安抚文案（语音 + 界面红字）
        this.emit('error', undefined, { error: new Error(t('soothe.llm')), phase: 'llm' });
        // 出错语音提示可关（默认开）：UI 红字错误始终显示，这里只控 TTS 播报
        if (getLlmConfig().errorPromptEnabled) this.prompt('soothe.llm', undefined, 'llm.failed');
        this.endRoundOnError();
        return;
      }

      if (!this._sentenceFromHandler) {
        if (buffer.trim()) void tts.enqueue(buffer);
        if (reply && reply !== text) {
          this.emit('llmDelta', reply);
          void tts.enqueue(reply);
        }
      }
      this.currentReply = reply; // 记住本轮播报文本，用于过滤播报声被识别成插话
      this.emit('llmDone', reply);
      this.history.push({ role: 'assistant', content: reply });

      // ── TTS 播报：保持 playAndRecord（麦克风始终开，KWS 可检测「你好小熊」打断）──
      // 播报声不被识别由 TTS 回调的 ducking 门控保证，不依赖 AEC。
      const aecOn = isAecEnabled();
      try {
        await configureAudioSession({ category: 'playAndRecord', activate: true });
      } catch { /* ignore */ }
      this.setPhase('speaking');
      this.cancelIdleTimers(); // 播报期间不安排「还在吗/退下」
      // AEC 开启才启用插话模式：VAD 提高阈值、多帧确认，过滤 TTS 残留回声
      if (aecOn) this.components.vad.setBargeInMode?.(true);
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
        /* 统一思考慢提示在 notifySpeechDone 时才停，播报期间继续累加 */
      }
      // 播报期间的音频门控统一由 TTS 回调（notifyTtsStart→ducking）处理，
      // 不再用 paused——paused 设置太晚（LLM 按句播放时就已出声），会漏掉播报声。
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        this.emit('error', undefined, { error: err as Error });
      }
      this.endRoundOnError();
    } finally {
      // 统一思考慢提示不在此时停：播报阶段仍属「思考中」，时间继续累加，直到 notifySpeechDone
      this.abortController = null;
    }
  }

  private async runAiHandler(
    text: string,
    onToken: (t: string) => void,
    signal: AbortSignal,
  ): Promise<string> {
    const handler = this.components.aiHandler!;
    const ctx: AiContext = {
      sessionId: this.id,
      history: this.history,
      signal,
      emit: (e: VoiceEvent) => {
        // LLM 第一次吐字：停「让我想想」，启「马上说给你听」（开始吐字→开始播报）
        if (e.type === 'llmDelta') { this.stopLlmSlow(); this.startTtsSlow(); }
        this.listeners.forEach(cb => cb(e));
      },
      // 工具调用在网关执行；RN 侧不持有 ToolRegistry
      callTool: async () => { throw new Error(t('error.toolOnRn')); },
      // 网关按句回调：立即送原生 TTS 播放（边生成边合成，不等网关攒完整句）
      onSentence: (sentence: string) => {
        this._sentenceFromHandler = true;
        void this.components.tts.enqueue(sentence);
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
    this.ttsWatchdog = setTimeout(() => {
      if (this.phase === 'speaking') {
        this.emit('error', undefined, { error: new Error(t('error.ttsTimeout')), phase: 'tts' });
        this.notifySpeechDone(false);
      }
    }, ttsTimeoutMs);
  }

  notifySpeechDone(emitEnd = true): void {
    if (this.ttsWatchdog) { clearTimeout(this.ttsWatchdog); this.ttsWatchdog = null; }
    this.currentReply = ''; // 播报结束，清除回声比对基准
    this.setDucking(false); // 整个播报结束才解除门控：句子间隔 >400ms 时也不会漏识别播报声
    this.stopThinkingSlow(); // 播报真正结束，停止累加的「思考中」慢提示
    this.components.vad.setBargeInMode?.(false); // 退出插话模式，恢复常规 VAD 灵敏度
    this.paused = false;
    void releaseAudioSession();
    // 播报超时跳过时不清定稿队列，保留「我说」内容；正常播完才出队
    if (emitEnd) this.emit('ttsEnd');
    if (this.disposed) return;
    // 回听态并重建流式 ASR：唤醒后可持续多轮对话，不必每次重新喊唤醒词。
    // 再次点击头像仍可 interrupt() 退回 idle。
    try { void configureAudioSession({ category: 'playAndRecord', activate: true }); } catch { /* ignore */ }
    this.setPhase('listening');
    this.ensureStreamingAsr();
    this.emit('listening');
    // 播报结束回到听态后，若用户不再理会，同样安排「还在吗」→「退下」
    this.scheduleIdleExit();
  }

  async stop(): Promise<void> {
    this.disposed = true;
    this.cancelIdleTimers();
    await this.interrupt();
    this.offAudioInterrupt?.();
    this.offAudioInterrupt = null;
    await releaseAudioSession();
    await this.components.kws.stop();
    await this.components.vad.stop();
  }
}
