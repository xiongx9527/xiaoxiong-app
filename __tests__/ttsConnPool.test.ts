/**
 * TTS 连接池借还逻辑：长连接复用、stop 作废。
 * 合成/WAV 逻辑在 streamingTts.ts（已验证），这里只测连接的借还。
 */
jest.mock('../src/config', () => ({ getApiKey: () => '' }));

import { acquireTtsConn, invalidateTtsPool, ttsPoolGeneration, getTtsConnStats } from '../src/core/voice/adapters/ttsConnPool';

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
});
