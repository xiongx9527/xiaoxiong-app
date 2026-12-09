/**
 * TTS WebSocket 连接池：只负责连接的借还，不碰合成/消息处理/WAV 生成。
 *
 * 服务端 /voice/v1/ws/inference 是长连接、可复用（duplex）：task-finished / task-failed
 * 都不关连接，可用新 task_id 连续发下一个 run-task。但 duplex 是「信道全双工」，不是并发
 * 多 task——同一连接同一时刻只能跑一个 task。ApiTts 多段并行合成，所以用 N=6 连接池。
 *
 * 合成逻辑与消息处理完全在原版 streamingTts.ts 里（已验证），本模块只提供连接对象，
 * 借出时清掉旧 handler，归还时标记 idle 供下次复用。
 */
import { getApiKey } from '../../../config';
import type { ApiEndpointConfig } from '../../../config';

// LLM 一次可吐 5 段（实测），池子小于段数就会排队超时→走 HTTP 兜底→断尾；留 1 条余量。
const POOL_SIZE = 6;
// 冷握手 + 长文本合成可能 >5s，5s 太短会误判超时误走兜底；15s 给足等待，仍不至于无限等。
const ACQUIRE_TIMEOUT_MS = 15000;
// 排队上限（与池子容量一致）：超出直接返回 null 走 HTTP 兜底，避免极端多段无限堆积。
const MAX_WAITERS = 6;
const IDLE_CLOSE_MS = 60000; // 连接空闲 60s 主动关，避免服务端空闲断开竞态

export type TtsConnState = 'idle' | 'connecting' | 'synthesizing' | 'ready' | 'failed';
export interface TtsConnStats {
  state: TtsConnState;
  total: number;
  busy: number;
  idle: number;
  queued: number;
  failed: number;
}

export interface PooledConn {
  ws: WebSocket;
  /** 归还连接（合成成功且 task-finished 后调用） */
  release: () => void;
  /** 作废连接（失败/超时/打断，关 WS 不复用） */
  invalidate: () => void;
}

type Conn = {
  ws: WebSocket;
  url: string;
  phase: 'connecting' | 'idle' | 'busy' | 'dead';
  idleTimer: ReturnType<typeof setTimeout> | null;
};

let gen = 0;

class TtsConnPool {
  constructor(private readonly max: number) {}

  private free: Conn[] = [];
  private all = new Set<Conn>();
  private waiters: Array<(c: Conn | null) => void> = [];
  private epoch = 0;
  private failedCount = 0;

  stats(): TtsConnStats {
    let busy = 0, connecting = 0;
    for (const c of this.all) {
      if (c.phase === 'busy') busy++;
      if (c.phase === 'connecting') connecting++;
    }
    const idle = this.free.length;
    const state: TtsConnState = busy > 0 ? 'synthesizing'
      : connecting > 0 ? 'connecting'
      : idle > 0 ? 'ready'
      : this.failedCount > 0 ? 'failed' : 'idle';
    return { state, total: this.all.size, busy, idle, queued: this.waiters.length, failed: this.failedCount };
  }

  get generation(): number { return this.epoch; }

  private url(api: ApiEndpointConfig): string {
    const base = api.baseUrl.replace(/\/$/, '').replace(/^http/, 'ws');
    const key = getApiKey(api.apiKey);
    return `${base}/ws/inference${key ? `?api_key=${encodeURIComponent(key)}` : ''}`;
  }

  /** 借一条连接：优先空闲 → 未达上限新建 → 排队（队列满/超时返回 null 走 HTTP 兜底） */
  async acquire(api: ApiEndpointConfig): Promise<PooledConn | null> {
    const url = this.url(api);
    while (this.free.length) {
      const c = this.free.pop()!;
      // 服务端可能已关闭连接（readyState=3 CLOSED），而 lease 清掉了 onclose，客户端并不知情。
      // 借出前必须确认连接还 OPEN（数值 1），否则借出去只会干等永不会触发的 onopen → 8s 建连超时。
      if (c.url === url && c.phase === 'idle' && c.ws.readyState === 1) return this.lease(c);
      this.destroy(c); // 死连接销毁，继续找下一条
    }
    // all 里非 busy 的死连接（建连失败/服务端关闭）也清掉，避免占着池子名额
    for (const c of [...this.all]) {
      if (c.phase !== 'busy' && c.ws.readyState === 3) this.destroy(c);
    }
    if (this.all.size < this.max) return this.lease(this.newConn(url));
    // 队列已满：直接返回 null 走 HTTP 兜底，不让等待者无限堆积。
    if (this.waiters.length >= MAX_WAITERS) return null;
    return new Promise<PooledConn | null>((resolve) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter(w => w !== give);
        resolve(null);
      }, ACQUIRE_TIMEOUT_MS);
      const give = (c: Conn | null) => { clearTimeout(timer); resolve(c ? this.lease(c) : null); };
      this.waiters.push(give);
    });
  }

  /** 借出：清旧 handler + 空闲 timer，标记 busy */
  private lease(c: Conn): PooledConn {
    if (c.idleTimer) { clearTimeout(c.idleTimer); c.idleTimer = null; }
    // 关键：清掉上一轮遗留的 handler，避免迟到的 task-finished/帧污染下一轮
    try { c.ws.onmessage = null; c.ws.onclose = null; c.ws.onerror = null; c.ws.onopen = null; } catch { /* ignore */ }
    c.phase = 'busy';
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      this.clearIdle(c);
      c.phase = 'idle';
      const give = this.waiters.shift();
      if (give) give(c);
      else { c.idleTimer = setTimeout(() => this.destroy(c), IDLE_CLOSE_MS); this.free.push(c); }
    };
    const fail = () => {
      if (settled) return;
      settled = true;
      this.failedCount++;
      this.destroy(c);
    };
    return { ws: c.ws, release: done, invalidate: fail };
  }

  /** stop()：作废全部连接与等待者 */
  invalidateAll(): void {
    this.epoch++;
    for (const c of [...this.all]) this.destroy(c);
    this.free = [];
    for (const w of this.waiters) w(null);
    this.waiters = [];
  }

  private newConn(url: string): Conn {
    const ws = new WebSocket(url);
    (ws as unknown as { binaryType: string }).binaryType = 'arraybuffer';
    const c: Conn = { ws, url, phase: 'connecting', idleTimer: null };
    this.all.add(c);
    return c;
  }

  private clearIdle(c: Conn): void {
    if (c.idleTimer) { clearTimeout(c.idleTimer); c.idleTimer = null; }
  }

  private destroy(c: Conn): void {
    this.all.delete(c);
    this.free = this.free.filter(x => x !== c);
    this.clearIdle(c);
    c.phase = 'dead';
    try { c.ws.onmessage = null; c.ws.onclose = null; c.ws.onerror = null; c.ws.onopen = null; c.ws.close(); } catch { /* ignore */ }
  }
}

const pool = new TtsConnPool(POOL_SIZE);

export function getTtsConnStats(): TtsConnStats { return pool.stats(); }
export function getTtsConnState(): TtsConnState { return pool.stats().state; }
export function invalidateTtsPool(): void { pool.invalidateAll(); }
export function ttsPoolGeneration(): number { return pool.generation; }
export function acquireTtsConn(api: ApiEndpointConfig): Promise<PooledConn | null> { return pool.acquire(api); }
export function nextTtsTaskId(): string { return `tts-${Date.now()}-${++gen}`; }
