/**
 * 流式 ASR（边识别边上传）：走语音服务的 WebSocket /voice/v1/ws/inference。
 *
 * 协议来源：app-product/xiaoxiong-app/contracts/README.md「对外 WS 实时接口」
 * （线上 /docs/ws 从同一章节抽取）。文本帧为 JSON，由 header.action 驱动；
 * 二进制帧为音频（16k / 16bit / 单声道）。
 *
 *   C→S run-task   { header:{action:'run-task'}, payload:{task:'asr', model?, provider?, parameters} }
 *   S→C task-started
 *   C→S 二进制音频帧（首帧带 WAV 头，之后裸 PCM）
 *   C→S finish-task
 *   S→C result-generated { payload.output.sentence.text }（可多条 partial）
 *   S→C task-finished
 *   S→C task-failed（不关连接，但本实现每任务新连接，简单可靠）
 */

import type { ApiEndpointConfig } from '../../../config';
import { getApiKey } from '../../../config';

type Callbacks = {
  /** isFinal=true 表示 task-finished，text 为整轮定稿 */
  onPartial: (text: string, isFinal: boolean) => void;
  onError?: (e: Error) => void;
  /** 服务端空闲断开：上层据此重建连接（不影响本轮已定稿结果） */
  onDisconnected?: () => void;
};

export function getStreamingAsrDiag(): string[] { return StreamingAsr.getDiagResults(); }

const OPEN_TIMEOUT_MS = 8000;
const FINISH_TIMEOUT_MS = 10000; // 服务端定稿是完整音频的第2次推理，长音频慢；3s 会超时丢半句
const MAX_RECONNECT = 2;      // 建连失败最多重试 2 次（共 3 次尝试）
const RECONNECT_BASE_MS = 400; // 退避基数：400 / 800ms

export class StreamingAsr {
  private ws: WebSocket | null = null;
  private started = false;
  /** WS 是否已就绪（收到 task-started），用于 UI 显示「连接中/采集中」 */
  isReady(): boolean { return this.started; }
  /** 连接是否已死（ws 已关）：用来区分「正在握手」和「空闲断开」，握手中不重建、断线才重建 */
  isDead(): boolean {
    return !this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING;
  }
  private finished = false;
  private accumulated = '';
  /** 第一帧带 WAV 头，后续帧裸 PCM；与调用方无关，内部保证每轮只加一次 */
  private frameSent = false;
  /** task-started 之前到达的 PCM 先缓冲，避免开口即说被吞掉 */
  private pending: Int16Array[] = [];
  private openTimer: ReturnType<typeof setTimeout> | null = null;
  private finishTimer: ReturnType<typeof setTimeout> | null = null;
  private finalResolve: { resolve: (text: string) => void; gen: number } | null = null;
  private disposed = false;

  /** 单调 task 序号（task_id 用；Date.now 同毫秒会撞车）与当前轮 id（服务端回传，用于迟到隔离） */
  private taskSeq = 0;
  private currentTaskId = '';
  /** 轮次代数：startTurn 每开一轮 ++，用于隔离上一轮迟到的 settleFinish */
  private turnGen = 0;
  /** open 时保存回调，后续复用轮共用同一套回调 */
  private cb: Callbacks | null = null;
  /** 等待 task-started 的 promise 槽（首轮建连与后续复用轮共用） */
  private readyWaiter: { resolve: () => void; reject: (e: Error) => void; gen: number } | null = null;
  /** 诊断：最近几条 result-generated 原文，定位丢字 */
  private static diagResults: string[] = [];
  static getDiagResults(): string[] { return StreamingAsr.diagResults.slice(-6); }
  private static logDiag(s: string): void {
    StreamingAsr.diagResults.push(s);
    if (StreamingAsr.diagResults.length > 12) StreamingAsr.diagResults.shift();
  }

  constructor(private readonly cfg: ApiEndpointConfig) {}

  get isStarted(): boolean { return this.started; }

  private clearOpenTimer(): void {
    if (this.openTimer) { clearTimeout(this.openTimer); this.openTimer = null; }
  }

  /** 连接 URL（端点固定 /voice/v1/ws/inference，baseUrl 已含 /voice/v1 前缀） */
  private url(): string {
    const httpBase = this.cfg.baseUrl.replace(/\/$/, '');
    const base = httpBase.replace(/^http/, 'ws');
    // 文档：API-Key 走 query 参数（浏览器 WebSocket 不能带自定义头）
    const resolvedKey = getApiKey(this.cfg.apiKey);
    const key = resolvedKey ? `?api_key=${encodeURIComponent(resolvedKey)}` : '';
    return `${base}/ws/inference${key}`;
  }

  /**
   * 开一轮识别：首轮建连（open），后续轮复用同一条 duplex 连接只发 run-task。
   * force=true 跳过幂等（唤醒/丢弃缓冲用），重置缓冲并开新 task。
   */
  async startTurn(cb?: Callbacks, force = false): Promise<void> {
    if (cb) this.cb = cb;
    if (!this.cb) throw new Error('ASR 未初始化回调');
    // 上一轮仍在采集且未 finish 也未在等定稿：幂等返回。
    // finalResolve 非空表示已发 finish-task 在等定稿，此时应允许开下一轮。
    if (!force && this.started && !this.finished && !this.finalResolve) return;
    // 连接已死（服务端空闲断开/出错）：走完整建连握手
    if (this.isDead()) { await this.open(this.cb); return; }
    // 连接活着：复用，重置轮次状态 + 发新 run-task + 等 task-started
    this.resetTurnState();
    this.sendRunTask();
    await this.waitReady();
  }

  /** 作废当前轮（interrupt 用）：清缓冲/finalResolve，让迟到 task-finished 失效；不关连接 */
  abortTurn(): void {
    this.turnGen++;
    this.pending = [];
    this.finalResolve = null;
    this.clearFinishTimer();
    this.finished = true;
  }

  /** 重置一轮的状态（不动 ws 连接） */
  private resetTurnState(): void {
    this.turnGen++;
    this.started = false;
    this.finished = false;
    this.accumulated = '';
    this.frameSent = false;
    this.pending = [];
    this.finalResolve = null;
    this.clearFinishTimer();
  }

  private clearFinishTimer(): void {
    if (this.finishTimer) { clearTimeout(this.finishTimer); this.finishTimer = null; }
  }

  /** 发 run-task（task_id 单调，服务端所有响应都回传该 id 用于迟到隔离） */
  private sendRunTask(): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const taskId = `asr-${++this.taskSeq}`;
    this.currentTaskId = taskId;
    ws.send(JSON.stringify({
      header: { action: 'run-task', task_id: taskId },
      payload: {
        task: 'asr',
        // model/provider 都不传，沿用服务端全局 STT_PROVIDER / STT_UPSTREAM_MODEL。
        parameters: { sample_rate: 16000, format: 'wav', interim_results: true },
      },
    }));
  }

  /** 等 task-started；8s 未回则 close 后重新建连（复用轮握手异常兜底） */
  private waitReady(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const gen = this.turnGen;
      this.readyWaiter = { resolve, reject, gen };
      this.openTimer = setTimeout(() => {
        if (this.readyWaiter?.gen !== gen) return;
        this.readyWaiter = null;
        // 复用轮握手超时：这条连接不可信，关掉重建一轮
        try { this.ws?.close(); } catch { /* ignore */ }
        this.ws = null;
        const cb = this.cb!;
        this.clearOpenTimer();
        void this.open(cb).then(resolve, reject);
      }, OPEN_TIMEOUT_MS);
    });
  }

  /** 建立连接并发 run-task，等待 task-started 后 resolve；失败按退避重试 */
  async open(cb: Callbacks): Promise<void> {
    this.cb = cb;
    const url = this.url();
    let lastErr: Error | null = null;
    for (let attempt = 0; attempt <= MAX_RECONNECT; attempt++) {
      if (this.disposed) throw new Error('ASR WS 已关闭');
      const isLast = attempt === MAX_RECONNECT;
      try {
        // 中间尝试静默，只有最后一次失败才上报，避免 base_url 不可用时刷屏报错
        await this.connectOnce(url, cb, !isLast);
        return;
      } catch (e) {
        lastErr = e as Error;
        if (!isLast) {
          await new Promise<void>(resolve => setTimeout(() => resolve(), RECONNECT_BASE_MS * (attempt + 1)));
        }
      }
    }
    // 最终失败：统一上报一次
    cb.onError?.(lastErr ?? new Error('ASR WS 连接失败'));
    throw lastErr ?? new Error('ASR WS 连接失败');
  }

  private connectOnce(url: string, cb: Callbacks, silent: boolean): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      // 重试前清掉上一次可能仍在 CONNECTING 的旧连接，避免其迟到回调干扰
      if (this.ws) { try { this.ws.close(); } catch { /* ignore */ } this.ws = null; }
      this.resetTurnState();
      const ws = new WebSocket(url);
      (ws as unknown as { binaryType: string }).binaryType = 'arraybuffer';
      this.ws = ws;
      let settled = false;

      this.openTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          const e = new Error('ASR WS 建立超时');
          if (!silent) cb.onError?.(e);
          reject(e);
        }
      }, OPEN_TIMEOUT_MS);

      ws.onopen = () => this.sendRunTask();

      ws.onmessage = (ev: WebSocketMessageEvent) => {
        const raw = ev.data;
        if (typeof raw !== 'string') return; // 二进制是 TTS，忽略
        let msg: {
          header?: { action?: string; task_id?: string; error_code?: string; error_message?: string };
          payload?: {
            output?: { sentence?: { text?: string; replace?: number }; text?: string };
          };
        };
        try { msg = JSON.parse(raw); } catch { return; }
        // 严格按 task_id 过滤：服务端所有响应都回传 task_id，迟到消息不污染当前轮
        if (msg.header?.task_id && msg.header.task_id !== this.currentTaskId) return;
        const action = msg.header?.action;

        if (action === 'task-started') {
          this.started = true;
          this.clearOpenTimer();
          // flush 缓冲帧：不丢掉「唤醒后立即说话」的开头
          const pending = this.pending;
          this.pending = [];
          for (const pcm of pending) this.sendFrame(pcm);
          // 唤醒 readyWaiter（首轮 connectOnce 和后续复用轮共用）
          if (this.readyWaiter && this.readyWaiter.gen === this.turnGen) {
            const w = this.readyWaiter; this.readyWaiter = null; w.resolve();
          }
          settled = true;
          resolve();
        } else if (action === 'result-generated') {
          // 增量：sentence.text 追加；sentence.replace 追加前从尾部删的字符数
          // displayed = displayed.slice(0, len - replace) + text
          const s = msg.payload?.output?.sentence ?? {};
          const text = s.text ?? msg.payload?.output?.text ?? '';
          const replace = s.replace ?? 0;
          StreamingAsr.logDiag(`r${replace}+[${text.slice(0, 16)}]`);
          this.accumulated = this.accumulated.slice(0, Math.max(0, this.accumulated.length - replace)) + text;
          cb.onPartial(this.accumulated, false);
        } else if (action === 'task-finished') {
          // 只在 finish() 在途时才上报定稿；上一轮迟到的 task-finished（finalResolve=null）直接忽略
          if (this.finalResolve) {
            this.finished = true;
            cb.onPartial(this.accumulated, true);
            this.settleFinish(this.finalResolve.gen);
          }
        } else if (action === 'task-failed') {
          const e = new Error(msg.header?.error_message || msg.header?.error_code || 'ASR 任务失败');
          cb.onError?.(e);
          if (!settled) { settled = true; this.clearOpenTimer(); reject(e); }
          else this.settleFinish(this.finalResolve?.gen ?? this.turnGen);
        }
        // task-started 的 streaming:'duplex' / pong 等无需处理
      };

      ws.onerror = () => {
        const e = new Error('ASR WebSocket 连接错误');
        if (!silent) cb.onError?.(e);
        if (!settled) { settled = true; this.clearOpenTimer(); reject(e); }
      };

      ws.onclose = () => {
        this.clearOpenTimer();
        // 必须在下面设 finished=true 之前读取：服务端空闲断开时走的是那个分支，
        // 若在之后读，wasFinished 恒为 true，onDisconnected 永不触发，上层不会重建连接。
        const wasFinished = this.finished;
        if (!this.finished && this.started) {
          this.finished = true;
          cb.onPartial(this.accumulated, true);
          this.settleFinish(this.finalResolve?.gen ?? this.turnGen);
        }
        this.started = false;
        if (!wasFinished) cb.onDisconnected?.();
        if (!settled) { settled = true; reject(new Error('ASR WS 关闭')); }
      };
    });
  }

  /**
   * 逐帧喂入 PCM。task-started 之前先缓冲，之后按「首帧 WAV 头 + 后续裸 PCM」发送。
   */
  feed(pcm: Int16Array): void {
    if (!this.started) { this.pending.push(pcm); return; }
    this.sendFrame(pcm);
  }

  private sendFrame(pcm: Int16Array): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    // 服务端契约（已核对 model-proxy/voice/openai_voice_server.py）：所有二进制帧直接 extend
    // 成一个 audio buffer，最后统一 _ws_fix_wav_header。所以首帧带 WAV 头、后续裸 PCM。
    const bytes = !this.frameSent
      ? pcmToWavBytes(pcm, 16000)
      : new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    this.frameSent = true;
    ws.send(bytes.buffer as ArrayBuffer);
  }

  /** 结束本次识别，返回定稿文本（等待 task-finished，带超时兜底）；幂等 */
  finish(): Promise<string> {
    // 已定稿或在途：直接返回，避免重复发 finish-task
    if (this.finished || this.finalResolve) return Promise.resolve(this.accumulated);
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || !this.started) {
      return Promise.resolve(this.accumulated);
    }
    return new Promise<string>((resolve) => {
      this.finalResolve = { resolve, gen: this.turnGen };
      ws.send(JSON.stringify({ header: { action: 'finish-task' }, payload: {} }));
      this.finishTimer = setTimeout(() => {
        if (this.finalResolve?.gen === this.turnGen) this.settleFinish(this.turnGen);
      }, FINISH_TIMEOUT_MS);
    });
  }

  /** gen 不匹配说明上一轮的迟到结算，忽略 */
  private settleFinish(gen: number): void {
    if (this.finalResolve && this.finalResolve.gen !== gen) return;
    this.clearFinishTimer();
    const resolve = this.finalResolve?.resolve;
    this.finalResolve = null;
    resolve?.(this.accumulated);
  }

  /** 一次性识别一段 PCM（插话用；内部自建连接，不与主连接互相干扰）
   *  onPartial 可选：识别过程中实时回传滚动文本，让插话「正在听」阶段就能显示文字 */
  async transcribeSegment(pcm: Int16Array, onPartial?: (text: string) => void): Promise<string> {
    await this.open({ onPartial: (text, isFinal) => { if (!isFinal) onPartial?.(text); }, onError: () => undefined });
    this.feed(pcm);
    const text = await this.finish();
    this.close();
    return text;
  }

  close(): void {
    this.disposed = true;
    this.clearOpenTimer();
    if (this.finishTimer) { clearTimeout(this.finishTimer); this.finishTimer = null; }
    try { this.ws?.close(); } catch { /* ignore */ }
    this.ws = null;
    this.started = false;
    this.finished = false;
    this.accumulated = '';
    this.frameSent = false;
    this.pending = [];
    this.finalResolve = null;
    this.readyWaiter = null;
    this.currentTaskId = '';
  }
}

/** Int16 PCM → WAV（16k mono）字节，带 RIFF 头 */
function pcmToWavBytes(pcm: Int16Array, sampleRate: number): Uint8Array {
  const header = 44;
  const bytes = pcm.length * 2;
  const buf = new ArrayBuffer(header + bytes);
  const view = new DataView(buf);
  const str = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  str(0, 'RIFF'); view.setUint32(4, 36 + bytes, true);
  str(8, 'WAVE'); str(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  str(36, 'data'); view.setUint32(40, bytes, true);
  let off = header;
  for (let i = 0; i < pcm.length; i++, off += 2) view.setInt16(off, pcm[i], true);
  return new Uint8Array(buf);
}
