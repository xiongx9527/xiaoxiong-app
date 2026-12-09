/**
 * 一句话只能提交一次给 LLM：
 * VAD 静音定稿（handleUtterance）与 ASR 静默兜底（finalizeByCharLimit）两条路径竞争，
 * 用 textSubmitted 锁保证谁先到谁生效，避免同一句进两次 LLM、历史存两条。
 */
const mockAppendMessage = jest.fn(async () => undefined);

jest.mock('../src/config', () => ({
  config: { retryTimes: 0, ttsTimeoutMs: 20000 },
  getApiKey: () => '',
  API_BASE: 'https://asr.test/voice/v1',
  API_ENDPOINTS: { asr: 'https://asr.test/voice/v1' },
}));
jest.mock('../src/core/i18n', () => ({ t: (k: string) => k, getLocale: () => 'zh' }));
jest.mock('../src/core/storage/sqliteBridge', () => ({ sqlite: { appendMessage: () => mockAppendMessage() } }));
jest.mock('../src/core/audio/audioSession', () => ({
  configureAudioSession: jest.fn(async () => undefined),
  releaseAudioSession: jest.fn(async () => undefined),
  onAudioInterrupted: jest.fn(() => () => undefined),
}));
jest.mock('../src/core/audio/sootheSounds', () => ({
  playSootheSound: jest.fn(async () => undefined),
  isSootheSoundReady: () => true,
  isAudioPlaying: () => false,
}));
jest.mock('../src/core/audio/aec3', () => ({ stopPlaybackEcho: jest.fn() }));
jest.mock('../src/core/voice/adapters/feedRecorder', () => ({
  startFeedRecord: jest.fn(), pushFeedChunk: jest.fn(), finishFeedRecord: jest.fn(), getFeedRecordPath: () => '',
}));
jest.mock('../src/core/voice/adapters/streamingAsr', () => ({ StreamingAsr: jest.fn() }));
jest.mock('../src/core/voice/adapters/ttsAdapters', () => ({ setTtsPlaybackCallbacks: jest.fn(), isTtsQueueEmpty: () => true }));
jest.mock('../src/core/session/idleExit', () => ({ IdleExitMonitor: jest.fn().mockImplementation(() => ({
  cancel: jest.fn(), sync: jest.fn(), getDebug: () => ({ stage: 0, canPrompt: false, block: '' }),
})) }));
jest.mock('../src/core/session/wakeConfig', () => ({ getWakeConfig: () => ({}) }));
jest.mock('../src/core/bargeInConfig', () => ({ isBargeInEnabled: () => false, getBargeInQueueLength: () => 5 }));
jest.mock('../src/core/autoExitConfig', () => ({ isAutoExitEnabled: () => false }));
jest.mock('../src/core/llmConfig', () => ({ getLlmConfig: () => ({ llmTimeoutMs: 12000, errorPromptEnabled: false }) }));
jest.mock('../src/core/promptTtsConfig', () => ({ getPromptTtsConfig: () => ({ enabled: false }) }));
jest.mock('../src/core/utils/retry', () => ({ withRetry: (fn: () => unknown) => fn() }));
jest.mock('../src/core/voice/modelPaths', () => ({
  splitIntoSentences: () => ({ ready: [], remaining: '' }),
  firstSegmentCut: (c: string[]) => c.length,
}));

import { VoiceSession } from '../src/core/session/VoiceSession';

type AnySession = {
  textSubmitted: boolean;
  generation: number;
  phase: string;
  streamPartial: string;
  answeringActive: boolean;
  listeners: Set<unknown>;
  components: { vad: { reset: () => void }; tts: unknown };
  streamingAsr: unknown;
  finalizeByCharLimit: () => Promise<void>;
  processText: (text: string) => Promise<void>;
};

function makeSession(): AnySession {
  // 绕过构造函数（依赖复杂），只测锁逻辑
  const s = Object.create(VoiceSession.prototype) as AnySession;
  s.textSubmitted = false;
  s.generation = 0;
  s.phase = 'listening';
  s.streamPartial = '今天天气怎么样';
  s.answeringActive = false;
  s.listeners = new Set();
  s.components = { vad: { reset: jest.fn() }, tts: {} };
  s.streamingAsr = { finish: jest.fn(async () => '') };
  return s;
}

describe('一句话只提交一次', () => {
  beforeEach(() => { mockAppendMessage.mockClear(); });

  it('finalizeByCharLimit 连续触发两次，只有第一次提交', async () => {
    const s = makeSession();
    const processText = jest.fn(async () => undefined);
    s.processText = processText as never;
    // mock hasMeaningfulText 走真实逻辑（中文有效）
    await s.finalizeByCharLimit();
    await s.finalizeByCharLimit();
    expect(processText).toHaveBeenCalledTimes(1);
    expect(s.textSubmitted).toBe(true);
  });

  it('解锁后新一轮可再次提交', async () => {
    const s = makeSession();
    const processText = jest.fn(async () => undefined);
    s.processText = processText as never;
    await s.finalizeByCharLimit();
    s.textSubmitted = false; // 模拟 beginListening / completeAnswer 解锁
    s.streamPartial = '明天天气';
    await s.finalizeByCharLimit();
    expect(processText).toHaveBeenCalledTimes(2);
  });
});
