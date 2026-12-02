/**
 * AecMic：iOS AVAudioEngine voice-processing 麦克风（系统级 AEC）的 JS 接口。
 */
import { NativeEventEmitter, NativeModules, Platform } from 'react-native';

const Native = NativeModules.AecMic as {
  start(bufferSize: number): Promise<void>;
  stop(): Promise<void>;
  isRunning(): Promise<boolean>;
  isAvailable(): Promise<boolean>;
} | undefined;

const emitter = Native ? new NativeEventEmitter(Native as never) : null;

export default {
  isAvailable(): boolean { return Platform.OS === 'ios' && !!Native; },
  async start(bufferSize = 1600): Promise<void> { await Native?.start(bufferSize); },
  async stop(): Promise<void> { await Native?.stop(); },
  addListener(event: 'onPcm' | 'onError', cb: (e: { pcm?: string; message?: string }) => void) {
    return emitter?.addListener(event, cb) ?? { remove: () => {} };
  },
};
