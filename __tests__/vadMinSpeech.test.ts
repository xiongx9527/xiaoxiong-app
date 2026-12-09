/**
 * VAD 最短语音段过滤：环境杂音/呼吸触发的极短段不送 ASR，避免识别成「嗯/我」碎片。
 * 时长用实际说话时长（不含尾随静音）判断，阈值来自配置，不硬编码。
 */
jest.mock('../src/core/vadConfig', () => {
  const state = { minSpeechMs: 400, pauseMs: 800, submitMs: 1200 };
  return {
    __state: state,
    // 必须补全 pauseMs/submitMs：vad.ts 用 getVadConfig().pauseMs 判断切段，
    // 缺失会让 silenceMs >= undefined 恒为 false → submitSegment 永不触发。
    getVadConfig: () => ({ ...state }),
    getVadThresholdParams: () => ({ margin: 150, noiseFactor: 2.4, floor: 50 }),
  };
});

import * as vadConfig from '../src/core/vadConfig';
import { SileroVad } from '../src/core/voice/adapters/vad';

const mockState = (vadConfig as unknown as { __state: { minSpeechMs: number } }).__state;
const FRAME = 160; // 10ms @ 16kHz
const loud = () => new Int16Array(FRAME).fill(8000);
const ambient = () => new Int16Array(FRAME).fill(100); // 环境底噪（振幅 0 会让 noiseFloor 被首帧语音抬高）

async function run(voicedFrames: number): Promise<Int16Array | undefined> {
  const vad = new SileroVad({ silenceMs: 1200 });
  await vad.start();
  let result: Int16Array | undefined;
  vad.onSpeechEnd(seg => { result = seg; });
  for (let i = 0; i < 10; i++) vad.feedAudio(ambient()); // 建立底噪基线
  for (let i = 0; i < voicedFrames; i++) vad.feedAudio(loud());
  for (let i = 0; i < 90; i++) vad.feedAudio(ambient()); // 900ms 静音 > pauseMs(800) → 切段
  jest.advanceTimersByTime(600); // 等 mergeTimer 定稿
  return result;
}

describe('VAD 最短语音段过滤', () => {
  beforeEach(() => { jest.useFakeTimers(); mockState.minSpeechMs = 200; });
  afterEach(() => { jest.useRealTimers(); });

  it('说话 30ms 的极短段被丢弃，发空段复位上层', async () => {
    const seg = await run(3);
    expect(seg).toBeDefined();
    expect(seg!.length).toBe(0);
  });

  it('说话 600ms 的正常段保留', async () => {
    const seg = await run(60);
    expect(seg).toBeDefined();
    expect(seg!.length).toBeGreaterThan(0);
  });

  it('配置为 0 时关闭过滤，极短段也保留', async () => {
    mockState.minSpeechMs = 0;
    const seg = await run(3);
    expect(seg!.length).toBeGreaterThan(0);
  });

  it('真人说的短字 200ms 默认保留（不误杀「我」「嗯」）', async () => {
    const seg = await run(20); // 200ms 说话
    expect(seg!.length).toBeGreaterThan(0);
  });

  it('阈值调高到 400ms 时，200ms 的短字也被丢弃（更抗干扰）', async () => {
    mockState.minSpeechMs = 400;
    const seg = await run(20); // 200ms 说话
    expect(seg!.length).toBe(0);
  });
});
