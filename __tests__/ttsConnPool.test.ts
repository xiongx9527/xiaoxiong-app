/**
 * TTS 连接池借还逻辑：长连接复用、stop 作废、配置即时生效。
 * 合成/WAV 逻辑在 streamingTts.ts（已验证），这里只测连接的借还。
 */
jest.mock('../src/config', () => ({ getApiKey: () => '' }));
// 配置走 mock：既能验证默认值，也能直接改值验证「设置页改动即时生效」，不依赖 AsyncStorage。
jest.mock('../src/core/ttsConfig', () => {
  const state = { poolSize: 6, acquireTimeoutMs: 15000, maxWaiters: 6, idleCloseMs: 60000 };
  return { __state: state, getTtsConfig: () => ({ ...state }) };
});

import * as ttsConfig from '../src/core/ttsConfig';
import { acquireTtsConn, invalidateTtsPool, ttsPoolGeneration, getTtsConnStats } from '../src/core/voice/adapters/ttsConnPool';

type CfgState = { poolSize: number; acquireTimeoutMs: number; maxWaiters: number; idleCloseMs: number };
const ttsState = (ttsConfig as unknown as { __state: CfgState }).__state;

type Ws = {
  readyState: number;
  onmessage?: ((ev: { data: string | ArrayBuffer }) => void) | null;
  onclose?: (() => void) | null;
  onerror?: (() => void) | null;
  onopen?: (() => void) | null;
  send: (d: string | ArrayBuffer) => void;
  close: () => void;
};

const sockets: Ws[] = [];
const cfg = { baseUrl: 'https://tts.test/voice/v1', apiKey: '', model: '' };

beforeEach(() => {
  sockets.length = 0;
  invalidateTtsPool();
  ttsState.poolSize = 6;
  ttsState.acquireTimeoutMs = 15000;
  ttsState.maxWaiters = 6;
  ttsState.idleCloseMs = 60000;
  (global as unknown as { WebSocket: unknown }).WebSocket = class implements Ws {
    static readonly OPEN = 1; static readonly CLOSED = 3; static readonly CLOSING = 2; static readonly CONNECTING = 0;
    readyState = 1;
    constructor(_url: string) { sockets.push(this as unknown as Ws); }
    send(_d: string | ArrayBuffer) { /* noop */ }
    close() { /* noop */ }
  } as unknown as typeof WebSocket;
});

describe('TTS 连接池借还', () => {
  it('3 段并行借 3 条连接', async () => {
    const c1 = await acquireTtsConn(cfg);
    const c2 = await acquireTtsConn(cfg);
    const c3 = await acquireTtsConn(cfg);
    expect(sockets.length).toBe(3);
    expect(c1).not.toBeNull(); expect(c2).not.toBeNull(); expect(c3).not.toBeNull();
    expect(getTtsConnStats().busy).toBe(3);
  });

  it('池子容量 6：6 段并行各借一条，不排队', async () => {
    const conns = await Promise.all(Array.from({ length: 6 }, () => acquireTtsConn(cfg)));
    expect(sockets.length).toBe(6);
    expect(conns.every(c => c !== null)).toBe(true);
    expect(getTtsConnStats().busy).toBe(6);
    expect(getTtsConnStats().queued).toBe(0);
    for (const c of conns) c!.release();
  });

  it('等待窗口 15s：5s 仍在排队，15s 后才返回 null', async () => {
    jest.useFakeTimers();
    try {
      const conns = await Promise.all(Array.from({ length: 6 }, () => acquireTtsConn(cfg)));
      expect(getTtsConnStats().queued).toBe(0);
      const pending = acquireTtsConn(cfg);
      expect(getTtsConnStats().queued).toBe(1);
      jest.advanceTimersByTime(5000);
      expect(getTtsConnStats().queued).toBe(1); // 5s 不再误判超时，仍在队列里等
      jest.advanceTimersByTime(10000);
      expect(await pending).toBeNull(); // 累计 15s 才超时返回 null
      expect(getTtsConnStats().queued).toBe(0);
      for (const c of conns) c!.release();
    } finally {
      jest.useRealTimers();
    }
  });

  it('排队上限 6：满 6 个后直接返回 null 走 HTTP 兜底', async () => {
    const conns = await Promise.all(Array.from({ length: 6 }, () => acquireTtsConn(cfg)));
    const waiting = Array.from({ length: 6 }, () => acquireTtsConn(cfg));
    expect(getTtsConnStats().queued).toBe(6);
    expect(await acquireTtsConn(cfg)).toBeNull(); // 队列满：直接 null
    expect(getTtsConnStats().queued).toBe(6);     // 没再增加
    for (const c of conns) c!.release();          // 逐个归还，等待队列依次拿到
    expect((await Promise.all(waiting)).every(c => c !== null)).toBe(true);
    expect(getTtsConnStats().queued).toBe(0);
  });

  it('release 后再次 acquire 复用同一连接（不新建）', async () => {
    const c1 = await acquireTtsConn(cfg);
    expect(sockets.length).toBe(1);
    c1!.release();
    expect(getTtsConnStats().idle).toBe(1);
    const c2 = await acquireTtsConn(cfg);
    expect(sockets.length).toBe(1); // 没新建
    expect(c2).not.toBeNull();
    c2!.release();
  });

  it('invalidate 关连接，不归还复用', async () => {
    const c1 = await acquireTtsConn(cfg);
    c1!.invalidate();
    expect(getTtsConnStats().total).toBe(0);
    const c2 = await acquireTtsConn(cfg);
    expect(sockets.length).toBe(2); // 新建，不复用
    c2!.release();
  });

  it('stop 作废全部连接与等待者', async () => {
    const c1 = await acquireTtsConn(cfg);
    expect(c1).not.toBeNull();
    const gen = ttsPoolGeneration();
    invalidateTtsPool();
    expect(ttsPoolGeneration()).toBe(gen + 1);
    expect(getTtsConnStats().total).toBe(0);
  });

  describe('设置页改参数即时生效', () => {
    it('连接池大小改 2：只建 2 条，第 3 段排队等归还', async () => {
      ttsState.poolSize = 2;
      const c1 = await acquireTtsConn(cfg);
      const c2 = await acquireTtsConn(cfg);
      expect(sockets.length).toBe(2);
      const pending = acquireTtsConn(cfg);
      expect(getTtsConnStats().queued).toBe(1);
      expect(sockets.length).toBe(2); // 没新建第 3 条
      c1!.release();
      expect(await pending).not.toBeNull(); // 排队者拿到归还的连接
      c2!.release();
    });

    it('排队上限改 1：满 1 个后再来直接返回 null', async () => {
      ttsState.maxWaiters = 1;
      const conns = await Promise.all(Array.from({ length: 6 }, () => acquireTtsConn(cfg)));
      const pending = acquireTtsConn(cfg);
      expect(getTtsConnStats().queued).toBe(1);
      expect(await acquireTtsConn(cfg)).toBeNull(); // 超出上限：走 HTTP 兜底
      expect(getTtsConnStats().queued).toBe(1);
      for (const c of conns) c!.release();
      expect(await pending).not.toBeNull();
    });

    it('等待超时改 1s：1s 后返回 null 走 HTTP 兜底', async () => {
      jest.useFakeTimers();
      try {
        ttsState.acquireTimeoutMs = 1000;
        const conns = await Promise.all(Array.from({ length: 6 }, () => acquireTtsConn(cfg)));
        const pending = acquireTtsConn(cfg);
        expect(getTtsConnStats().queued).toBe(1);
        jest.advanceTimersByTime(1000);
        expect(await pending).toBeNull();
        for (const c of conns) c!.release();
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
