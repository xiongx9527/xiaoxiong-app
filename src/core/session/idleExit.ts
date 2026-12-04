/**
 * 空闲退下状态机：独立监听「还在吗 → 退下」两段静音计时。
 *
 * 设计：只关心一个状态——是否该计时。外部任何状态变化都调 sync(snapshot)，
 * 由它统一决定 arm / cancel，调用方不用各自管理计时器。
 * 连续两段静音都达成才退下：
 *   stage0 → 静音1(promptMs) → 播「还在吗」 → stage2 → 静音2(exitMs) → 播「再见」退下
 * 任意状态变化使静音不成立 → 两段清零重来。
 */

export interface IdleSnapshot {
  phase: string;
  speechActive: boolean;
  recognizing: boolean;
  answeringActive: boolean;
  ducking: boolean;
  disposed: boolean;
}

export interface IdleDebug {
  stage: number;
  toStillThereMs: number;
  toExitMs: number;
  canPrompt: boolean;
  /** 阻塞计时的原因（诊断用）：speech/recognizing/answering/ducking/phase/disposed */
  block: string;
}

export interface IdleCallbacks {
  getState: () => IdleSnapshot;
  getTiming: () => { promptMs: number; exitMs: number };
  onStillThere: () => void; // 播「还在吗」
  onExit: () => void;       // 播「再见」并退下
}

export class IdleExitMonitor {
  private stage: 0 | 1 | 2 = 0;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private armedAt = 0;
  private totalMs = 0;
  private cancelTimer: ReturnType<typeof setTimeout> | null = null; // 延迟取消：过滤 speechActive 瞬时抖动
  private listeners = new Set<() => void>();

  constructor(private readonly cb: IdleCallbacks) {}

  /** 监听退下状态变化（调试面板用） */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }
  private notify(): void { this.listeners.forEach(fn => fn()); }

  /** 任意状态变化都调这里：统一决定 arm / cancel */
  sync(): void {
    if (!this.canPrompt()) {
      // 延迟取消：播报尾音/噪音让 speechActive 瞬时抖动、提示音 ducking 期间，都不该把倒数清零。
      // 1500ms 内恢复 canPrompt 就撤销取消；持续 false 才真正 cancel（真说话/阶段切换）。
      // 1500ms 覆盖短提示音的 ducking（playPromptMp3 播完即解除）。
      if (!this.cancelTimer) {
        this.cancelTimer = setTimeout(() => {
          this.cancelTimer = null;
          if (!this.canPrompt()) this.cancel();
        }, 1500);
      }
      return;
    }
    // 恢复可计时：撤销待取消，倒数继续（关键：不清零、不重来）
    if (this.cancelTimer) { clearTimeout(this.cancelTimer); this.cancelTimer = null; }
    if (this.timers.length) return; // 当前段正在计时
    const { promptMs, exitMs } = this.cb.getTiming();
    if (this.stage === 0) {
      this.stage = 1;
      this.armedAt = Date.now();
      this.totalMs = promptMs;
      this.timers.push(setTimeout(() => {
        this.timers = [];
        if (this.stage !== 1 || !this.canPrompt()) return;
        this.cb.onStillThere();       // 内部会开 ducking → 触发 sync（延迟 cancel）
        // 已进入 stage2，撤销 onStillThere 可能设下的待取消，避免 500ms 后把 stage2 计时清掉
        if (this.cancelTimer) { clearTimeout(this.cancelTimer); this.cancelTimer = null; }
        this.stage = 2;
        this.armedAt = 0;
        this.totalMs = 0;
        this.notify();
      }, promptMs));
    } else if (this.stage === 2) {
      this.armedAt = Date.now();
      this.totalMs = exitMs;
      this.timers.push(setTimeout(() => {
        this.timers = [];
        if (this.stage !== 2 || !this.canPrompt()) return;
        this.cb.onExit();
      }, exitMs));
    }
    this.notify();
  }

  /** 强制清零（打断/停止时用） */
  cancel(): void {
    if (this.cancelTimer) { clearTimeout(this.cancelTimer); this.cancelTimer = null; }
    this.timers.forEach(t => clearTimeout(t));
    this.timers = [];
    this.stage = 0;
    this.armedAt = 0;
    this.totalMs = 0;
    this.notify();
  }

  /** 触发计时的充要条件：正在听 + 没在说话/回答/播报门控。
   *  不看 recognizing：它经常因 ASR 收到 partial 但没定稿而卡 true，导致「还在吗」永不计时；
   *  speechActive（VAD 是否检测到人声）才是「用户在不在说话」的可靠信号。 */
  private canPrompt(): boolean {
    const s = this.cb.getState();
    return s.phase === 'listening' && !s.speechActive
      && !s.answeringActive && !s.ducking && !s.disposed;
  }

  /** 调试：距「还在吗」/「退下」还剩多少毫秒 */
  getDebug(): IdleDebug {
    const { promptMs, exitMs } = this.cb.getTiming();
    const elapsed = this.armedAt ? Date.now() - this.armedAt : 0;
    let toStill = promptMs, toExit = promptMs + exitMs;
    if (this.stage === 1) {
      toStill = Math.max(0, promptMs - elapsed);
      toExit = toStill + exitMs;
    } else if (this.stage === 2) {
      toStill = 0;
      toExit = Math.max(0, exitMs - elapsed);
    }
    const s = this.cb.getState();
    let block = '';
    if (s.phase !== 'listening') block = `phase:${s.phase}`;
    else if (s.disposed) block = 'disposed';
    else if (s.ducking) block = 'ducking';
    else if (s.answeringActive) block = 'answering';
    else if (s.speechActive) block = 'speechActive';
    return { stage: this.stage, toStillThereMs: toStill, toExitMs: toExit, canPrompt: this.canPrompt(), block };
  }
}
