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
import { splitIntoSentences } from '../voice/modelPaths';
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

  constructor(
    private readonly components: VoiceComponents,
    private readonly config: VoiceSessionConfig = DEFAULT_SESSION_CONFIG,
  ) {
    this.id = `vs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    this.wire();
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
    this.abortController?.abort();
    await this.components.tts.stop();
    await releaseAudioSession();
    this.paused = false;
    this.setPhase('idle');
    this.emit('bargeIn');
  }

  private async handleUtterance(audio: Int16Array): Promise<void> {
    const { asr, aiHandler, llm, tts } = this.components;
    this.setPhase('thinking');

    let text = await asr.transcribe(audio);
    if (!text.trim()) { this.setPhase('idle'); return; }
    this.emit('asrFinal', text);

    this.history.push({ role: 'user', content: text });
    this.abortController = new AbortController();
    const signal = this.abortController.signal;

    let buffer = '';
    const onToken = (token: string) => {
      buffer += token;
      this.emit('llmDelta', token);
      // 网关已按句回调时，不再在 RN 侧攒句，避免重复 TTS
      if (!this.config.splitSentences || this._sentenceFromHandler) return;
      const { ready, remaining } = splitIntoSentences(buffer);
      for (const sentence of ready) void tts.enqueue(sentence);
      buffer = remaining;
    };

    try {
      this.emit('llmStart');
      if (!aiHandler && !llm) {
        throw new Error(t('error.gatewayNotReady'));
      }
      const reply = aiHandler
        ? await this.runAiHandler(text, onToken, signal)
        : await llm!.generate(text, onToken, signal);
      if (!this._sentenceFromHandler) {
        if (buffer.trim()) void tts.enqueue(buffer);
        if (reply && reply !== text) {
          // 无句回调兜底：AiHandler 返回完整文本时补发一次
          this.emit('llmDelta', reply);
          void tts.enqueue(reply);
        }
      }
      this.emit('llmDone', reply);
      this.history.push({ role: 'assistant', content: reply });

      // TTS 播报：切到播放类音频会话（蓝牙/外放）
      await configureAudioSession({ category: 'playback', activate: true });
      this.setPhase('speaking');
      this.emit('ttsStart', reply);
      if (this.config.pauseMicWhileSpeaking && tts.pauseMicWhileSpeaking) {
        this.paused = true;
      }
      // 真实实现应等待 TTS 队列播完；这里用事件驱动，由播放器回调 stop 后恢复。
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        this.emit('error', undefined, { error: err as Error });
      }
      this.setPhase('idle');
    } finally {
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
    return (await result as Promise<string>) ?? '';
  }

  /** TTS 播报结束回调：释放播放会话，恢复待唤醒 */
  notifySpeechDone(): void {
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
