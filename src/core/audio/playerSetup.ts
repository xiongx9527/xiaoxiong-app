/**
 * 真机播放器注入（一次性）：把 expo-av / expo-speech 接到三个注入点。
 *
 * 覆盖：
 * 1) setAudioPlayer    —— 远程 TTS 合成音频（URL / blob URI，字符串）
 * 2) setSoothePlayer   —— 本地静态安抚 MP3（Metro require 资源 ID，number）
 * 3) setSystemTtsImpl  —— 系统 TTS（expo-speech，OS 自带，主 TTS 故障时的兜底）
 *
 * 调用时机：App 启动、网关就绪后；未调用时各通道静默降级（不阻塞主闭环）。
 */

import { Audio } from 'expo-av';
import * as Speech from 'expo-speech';
import { getLocale } from '../i18n';
import { setRemoteTtsPlayer } from '../factory';
import { setSoothePlayer } from './sootheSounds';
import { setAudioSessionImpl } from './audioSession';
import { setSystemTtsImpl } from '../voice/adapters/ttsAdapters';

let sound: Audio.Sound | null = null;
let installed = false;

/** 统一播放：source 为字符串 URL 或数字资源 ID */
async function playSource(source: string | number): Promise<void> {
  // 复用同一实例，换源前先 unload 避免资源泄漏
  if (sound) {
    try { await sound.unloadAsync(); } catch { /* ignore */ }
    sound = null;
  }
  await Audio.setAudioModeAsync({
    playsInSilentModeIOS: true,
    staysActiveInBackground: false,
    shouldDuckAndroid: false, // 安抚提示用「暂停而非 Duck」策略
  });
  const { sound: s } = await Audio.Sound.createAsync(
    typeof source === 'number' ? source : { uri: source },
    { shouldPlay: true },
  );
  sound = s;
  await new Promise<void>((resolve, reject) => {
    s.setOnPlaybackStatusUpdate((status) => {
      if (!status.isLoaded) { reject(new Error('音频加载失败')); return; }
      if (status.didJustFinish) resolve();
    });
  });
}

/** 系统 TTS（OS 自带，不依赖网络/API） */
async function systemSpeak(text: string): Promise<void> {
  const lang = getLocale().startsWith('en') ? 'en-US' : 'zh-CN';
  return new Promise<void>((resolve) => {
    Speech.speak(text, {
      language: lang,
      onDone: () => resolve(),
      onError: () => resolve(), // 系统 TTS 失败也不阻塞，上层会再降级静态 MP3
    });
  });
}

/** 安装播放器（幂等） */
export function installPlayers(): void {
  if (installed) return;
  installed = true;

  // 远程 TTS（字符串 URI）
  setRemoteTtsPlayer(async (uri: string) => { await playSource(uri); });
  // 静态安抚音（Metro 资源 ID）
  setSoothePlayer(async (source: number) => { await playSource(source); });
  // 系统 TTS 兜底
  setSystemTtsImpl(systemSpeak, async () => { await Speech.stop(); });

  // 音频会话（expo-av 的 AudioMode 即音频焦点管理；record/playback 切换）
  setAudioSessionImpl({
    setCategory: async (opts) => {
      await Audio.setAudioModeAsync({
        playsInSilentModeIOS: true,
        allowsRecordingIOS: opts.category === 'record' || opts.category === 'playAndRecord',
        staysActiveInBackground: false,
        shouldDuckAndroid: opts.mixWithOthers === true,
      });
    },
    setActive: async (active) => {
      // expo-av 通过 setAudioModeAsync 隐式管理激活状态
      await Audio.setAudioModeAsync({ playsInSilentModeIOS: active });
    },
  });
}

/** 停止当前播放（打断时也可调用） */
export async function stopPlayback(): Promise<void> {
  if (sound) {
    try { await sound.stopAsync(); await sound.unloadAsync(); } catch { /* ignore */ }
    sound = null;
  }
  await Speech.stop();
}
