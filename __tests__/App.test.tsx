/**
 * @format
 */

// react-native-webview@14 的 index.js 是 ESM，RN Jest preset 默认不转换它；
// 本测试只做渲染冒烟，不需要真实 WebView。项目内 dataListPanel.test.ts 同此 hack。
jest.mock('react-native-webview', () => ({ WebView: () => null }));
// expo-linear-gradient 会连带加载 expo-modules-core 原生模块，Jest 环境无原生侧；冒烟测试用纯 View。
jest.mock('expo-linear-gradient', () => ({ LinearGradient: ({ children }: { children?: unknown }) => children }));
// AsyncStorage 官方 Jest mock：纯 JS 内存实现，避免原生模块缺失报错。
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
// react-native-microphone-stream 构造 NativeEventEmitter 需要原生模块。
jest.mock('react-native-microphone-stream', () => ({
  __esModule: true,
  default: { startRecording: jest.fn(), stopRecording: jest.fn(), setOnAudioData: jest.fn() },
}));
// expo-audio 在 jest-expo 下缺少原生类原型，冒烟测试给空播放器。
jest.mock('expo-audio', () => ({
  createAudioPlayer: jest.fn().mockReturnValue({
    remove: jest.fn(), play: jest.fn(), pause: jest.fn(),
    addListener: jest.fn().mockReturnValue({ remove: jest.fn() }),
  }),
  setAudioModeAsync: jest.fn().mockResolvedValue(undefined),
  setIsAudioActiveAsync: jest.fn().mockResolvedValue(undefined),
}));
// expo-location/next 是新 API，jest-expo 尚未 mock 其原生模块。
jest.mock('expo-location/next', () => ({
  Location: {
    requestForegroundPermissions: jest.fn().mockResolvedValue({ status: 'denied' }),
    getPosition: jest.fn().mockResolvedValue(null),
    reverseGeocode: jest.fn().mockResolvedValue([]),
  },
}));
// react-native-sound 是纯原生模块，Jest 环境未链接；冒烟测试给空实现。
jest.mock('react-native-sound', () => {
  const Sound = jest.fn().mockImplementation((_path: string, _base: string, cb?: (err: unknown) => void) => {
    cb?.(null);
    return { play: (done?: (ok: boolean) => void) => done?.(true), stop: () => {}, release: () => {}, setVolume: () => {} };
  });
  (Sound as unknown as { setCategory: () => void }).setCategory = () => {};
  (Sound as unknown as { setMode: () => void }).setMode = () => {};
  return { __esModule: true, default: Sound };
});
// 以下 expo 模块以 ESM 发布且依赖原生侧，冒烟测试统一给空实现。
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn().mockResolvedValue(null),
  setItemAsync: jest.fn().mockResolvedValue(undefined),
  deleteItemAsync: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn().mockResolvedValue(undefined),
  getStringAsync: jest.fn().mockResolvedValue(''),
}));
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: jest.fn().mockResolvedValue({ canceled: true }),
  launchCameraAsync: jest.fn().mockResolvedValue({ canceled: true }),
  requestMediaLibraryPermissionsAsync: jest.fn().mockResolvedValue({ granted: true }),
  requestCameraPermissionsAsync: jest.fn().mockResolvedValue({ granted: true }),
  MediaTypeOptions: { Images: 'Images' },
}));
// expo-file-system 的 Paths 在 Jest 无原生侧；给空路径避免拼路径时崩。
jest.mock('expo-file-system', () => ({
  Paths: {
    bundle: { uri: 'file:///tmp/bundle' },
    cache: { uri: 'file:///tmp/cache' },
    document: { uri: 'file:///tmp/document' },
  },
}));
// asr/tts 适配器走 legacy 子路径，必须和主路径分开 mock，否则会加载原生模块。
jest.mock('expo-file-system/legacy', () => ({
  writeAsStringAsync: jest.fn().mockResolvedValue(undefined),
  deleteAsync: jest.fn().mockResolvedValue(undefined),
  EncodingType: { Base64: 'base64', UTF8: 'utf8' },
}));
// expo-speech 的原生 TTS 在 Jest 不可用；speak 立即回调完成。
jest.mock('expo-speech', () => ({
  speak: jest.fn((_text: string, opts?: { onDone?: () => void }) => opts?.onDone?.()),
  stop: jest.fn().mockResolvedValue(undefined),
}));
// expo-sqlite 在 Jest 下无原生 DB；内存空库足够 App 渲染冒烟。
jest.mock('expo-sqlite', () => ({
  openDatabaseSync: jest.fn(() => ({
    execSync: jest.fn(),
    getAllSync: jest.fn(() => []),
    runSync: jest.fn(),
  })),
}));
// networkMonitor 的 15s 轮询 + 异步探测会在测试 teardown 后触发 setState，导致进程崩溃。
jest.mock('../src/core/networkMonitor', () => ({
  startNetworkMonitor: jest.fn(),
  stopNetworkMonitor: jest.fn(),
  onNetworkChange: jest.fn(() => jest.fn()),
  getNetworkQuality: jest.fn(() => 'strong'),
  getNetworkInfo: jest.fn(() => ({})),
}));
// NetInfo 缺原生 mock 会在 App 启动时读 isInternetReachable 崩溃。
jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    addEventListener: jest.fn(() => jest.fn()),
    fetch: jest.fn().mockResolvedValue({ isInternetReachable: true, type: 'wifi' }),
  },
}));

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';

// App 启动会挂 15s 的 NetInfo 轮询 setInterval；用假定时器避免 open handle 拖住 Jest 退出。
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test('renders correctly', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | null = null;
  await ReactTestRenderer.act(async () => {
    renderer = ReactTestRenderer.create(<App />);
  });
  await ReactTestRenderer.act(async () => {
    renderer!.unmount();
  });
});
