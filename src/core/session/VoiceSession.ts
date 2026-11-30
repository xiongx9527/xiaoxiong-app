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
import { playSootheSound, isSootheSoundReady, type SootheSoundKey } from '../audio/sootheSounds';
import {
  configureAudioSession,
  releaseAudioSession,
  onAudioInterrupted,
} from '../audio/audioSession';

type Phase = 'idle' | 'wake' | 'listening' | 'thinking' | 'speaking';

export class VoiceSession {
  readonly id: string;
  private phase: Phase = 'idle';
  private listeners = new Set<VoiceEventListener>();
  private history: AiContext['history'] = [];
  private abortController: AbortController | null = null;
  private paused = false;
  private disposed = false;
  private offAudioInterrupt: (() => void) | null = null;
  private _sentenceFromHandler = false;
  private ttsWatchdog: ReturnType<typeof setTimeout> | null = null;
  /** 每轮对话递增；超时/失败后旧请求迟到的回调（onToken/onSentence）据此丢弃 */
  private generation = 0;

  constructor(
    private readonly components: VoiceComponents,
    private readonly config: VoiceSessionConfig = DEFAULT_SESSION_CONFIG,
  ) {
    this.id = `vs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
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
        if (this.disposed || this.phase === 'speaking' || this.phase === 'thinking') return;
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

    vad.onSpeechStart(() => this.emit('speechStart'));
    vad.onSpeechEnd(async segment => {
      if (this.disposed || this.phase !== 'listening') return;
      await this.handleUtterance(segment);
    });

    this.setPhase('idle');
    void asr;
  }

  /** 按键说话：跳过 KWS，直接进入监听 */
  async pushToTalk(): Promise<void> {
    if (this.phase === 'speaking') await this.interrupt();
    await this.beginListening();
  }

  private async beginListening(): Promise<void> {
    // 采集/识别：激活录音类音频会话
    await configureAudioSession({ category: 'playAndRecord', activate: true });
    this.components.asr.reset();
    this.setPhase('listening');
    this.emit('listening');
  }

  /** 音频馈入：由麦克风 PCM 流调用；播报期间可选暂停，避免自唤醒/回声 */
  feedAudio(pcm: Int16Array): void {
    if (this.disposed) return;
    if (this.paused) return;
    this.components.kws.feedAudio(pcm);
    if (this.phase === 'listening') this.components.vad.feedAudio(pcm);
  }

  /** 打断：停止 TTS 与 LLM 生成，回到可唤醒状态 */
  async interrupt(): Promise<void> {
    this.generation++; // 打断即作废当前轮，迟到结果不播报
    this.abortController?.abort();
    if (this.ttsWatchdog) { clearTimeout(this.ttsWatchdog); this.ttsWatchdog = null; }
    await this.components.tts.stop();
    await releaseAudioSession();
    this.paused = false;
    this.setPhase('idle');
    this.emit('bargeIn');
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
    this.emit('llmDelta', text); // UI 文字（辅助）
    this.speakWithFallback(text, soundKey); // 主TTS → 系统TTS → 静态MP3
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

  private async handleUtterance(audio: Int16Array): Promise<void> {
    const { asr, aiHandler, llm, tts } = this.components;
    this.setPhase('thinking');
    const retries = config.retryTimes ?? 2;
    const gen = ++this.generation; // 本轮标识；超时/失败后旧回调失效

    // ── ASR：慢提示 + 重试 + 失败安抚（语音） ──
    const clearAsrSlow = this.slowPrompt('soothe.slow.asr', config.slowPromptMs?.asr, 'slow.asr');
    let text = '';
    try {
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
    } catch (e) {
      clearAsrSlow();
      this.generation++;
      this.emit('error', undefined, { error: e as Error, phase: 'asr' });
      this.prompt('soothe.asr', undefined, 'asr.failed'); // 语音安抚：没听清，请再说一遍
      this.setPhase('idle');
      return;
    } finally {
      clearAsrSlow();
    }
    if (!text.trim()) { this.setPhase('idle'); return; }
    this.emit('asrFinal', text);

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

    const clearLlmSlow = this.slowPrompt('soothe.slow.llm', config.slowPromptMs?.llm, 'slow.llm');
    try {
      this.emit('llmStart');
      if (!aiHandler && !llm) throw new Error(t('error.gatewayNotReady'));

      // ── LLM：超时(默认12s) + 重试 + 失败安抚（语音） ──
      // 不能等底层 30s 默认超时：超过阈值即判失败安抚，不让用户干等
      let reply: string;
      try {
        const timeoutMs = config.llmTimeoutMs ?? 12000;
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
        clearLlmSlow();
        this.emit('error', undefined, { error: e as Error, phase: 'llm' });
        this.prompt('soothe.llm', undefined, 'llm.failed'); // 语音安抚：暂时想不出来
        this.setPhase('idle');
        return;
      }

      if (!this._sentenceFromHandler) {
        if (buffer.trim()) void tts.enqueue(buffer);
        if (reply && reply !== text) {
          this.emit('llmDelta', reply);
          void tts.enqueue(reply);
        }
      }
      this.emit('llmDone', reply);
      this.history.push({ role: 'assistant', content: reply });

      // ── TTS 播报：切播放会话 + 慢提示 + 失败安抚 ──
      await configureAudioSession({ category: 'playback', activate: true });
      this.setPhase('speaking');
      this.emit('ttsStart', reply);
      const clearTtsSlow = this.slowPrompt('soothe.slow.tts', config.slowPromptMs?.tts, 'slow.tts');
      try {
        // enqueue 在真实实现中应等待播完；这里 try 包裹捕获启动失败
        await withRetry(async () => { /* 播报由 onAudioChunk 事件驱动，留接口 */ }, { retries });
        // watchdog：若 notifySpeechDone 迟迟不来，超时后自动恢复，避免卡在 speaking
        const ttsTimeoutMs = config.ttsTimeoutMs ?? 20000;
        this.ttsWatchdog = setTimeout(() => {
          if (this.phase === 'speaking') {
            this.emit('error', undefined, { error: new Error(t('error.ttsTimeout')), phase: 'tts' });
            this.notifySpeechDone();
          }
        }, ttsTimeoutMs);
      } finally {
        clearTtsSlow();
      }
      if (this.config.pauseMicWhileSpeaking && tts.pauseMicWhileSpeaking) {
        this.paused = true;
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        this.emit('error', undefined, { error: err as Error });
      }
      this.setPhase('idle');
    } finally {
      clearLlmSlow();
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
      emit: (e: VoiceEvent) => this.listeners.forEach(cb => cb(e)),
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

  /** TTS 播报结束回调：释放播放会话，恢复待唤醒 */
  notifySpeechDone(): void {
    if (this.ttsWatchdog) { clearTimeout(this.ttsWatchdog); this.ttsWatchdog = null; }
    this.paused = false;
    void releaseAudioSession();
    this.setPhase('idle');
    this.emit('ttsEnd');
  }

  async stop(): Promise<void> {
    this.disposed = true;
    await this.interrupt();
    this.offAudioInterrupt?.();
    this.offAudioInterrupt = null;
    await releaseAudioSession();
    await this.components.kws.stop();
    await this.components.vad.stop();
  }
}
