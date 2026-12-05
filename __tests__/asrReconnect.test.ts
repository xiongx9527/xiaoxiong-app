/**
 * ASR WS 服务端空闲断开时必须通知上层重建连接：
 * 「重新唤醒第一句顺、后续识别不了」的根因是 onclose 里 wasFinished 读取时机错误，
 * 导致 onDisconnected 永不触发。
 */
jest.mock('../src/config', () => ({
  config: { apiKey: '' },
  getApiKey: () => '',
  API_BASE: 'https://asr.test/voice/v1',
  API_ENDPOINTS: { asr: 'https://asr.test/voice/v1' },
}));

import { StreamingAsr } from '../src/core/voice/adapters/streamingAsr';

type WsHandler = {
  onopen?: () => void;
  onmessage?: (ev: { data: string }) => void;
  onerror?: () => void;
  onclose?: () => void;
  close?: () => void;
  send?: (data: unknown) => void;
  readyState?: number;
};

let lastWs: WsHandler;
let openCount = 0;
let sentFrames: unknown[] = [];

beforeEach(() => {
  openCount = 0;
  sentFrames = [];
  (global as unknown as { WebSocket: unknown }).WebSocket = class {
    static readonly OPEN = 1;
    static readonly CLOSED = 3;
    static readonly CLOSING = 2;
    static readonly CONNECTING = 0;
    readyState = 1;
    constructor(_url: string) {
      lastWs = this as unknown as WsHandler;
      openCount++;
    }
    send(data: unknown) { sentFrames.push(data); }
    close() { /* noop */ }
  } as unknown as typeof WebSocket;
});

function connect(asr: StreamingAsr, onDisconnected: () => void): void {
  void asr.open({ onPartial: () => undefined, onDisconnected, onError: () => undefined });
  lastWs.onmessage?.({ data: JSON.stringify({ header: { action: 'task-started' } }) });
}

describe('StreamingAsr.onclose 重建通知', () => {
  it('服务端空闲断开（未 finish）触发 onDisconnected', () => {
    const asr = new StreamingAsr({ baseUrl: 'https://asr.test/voice/v1', apiKey: '', model: '' });
    const onDisconnected = jest.fn();
    connect(asr, onDisconnected);
    expect(asr.isReady()).toBe(true);

    lastWs.onclose?.(); // 服务端空闲断开

    expect(onDisconnected).toHaveBeenCalledTimes(1);
    expect(asr.isReady()).toBe(false);
  });

  it('finish 后的正常关闭不触发 onDisconnected', async () => {
    const asr = new StreamingAsr({ baseUrl: 'https://asr.test/voice/v1', apiKey: '', model: '' });
    const onDisconnected = jest.fn();
    connect(asr, onDisconnected);
    // 真实流程：先 finish()（finalResolve 在途），再收 task-finished
    const finished = asr.finish();
    lastWs.onmessage?.({ data: JSON.stringify({ header: { action: 'task-finished' } }) });
    await finished;

    lastWs.onclose?.();

    expect(onDisconnected).not.toHaveBeenCalled();
  });
});
