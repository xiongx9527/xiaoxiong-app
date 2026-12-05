/**
 * 真机播放器注入（一次性）：把 expo-audio / expo-speech 接到三个注入点。
 *
 * 覆盖：
 * 1) setAudioPlayer    —— 远程 TTS 合成音频（URL / blob URI，字符串）
 * 2) setSoothePlayer   —— 本地静态安抚 MP3（Metro require 资源 ID，number）
 * 3) setSystemTtsImpl  —— 系统 TTS（expo-speech，OS 自带，主 TTS 故障时的兜底）
 *
 * 调用时机：App 启动、网关就绪后；未调用时各通道静默降级（不阻塞主闭环）。
 * 说明：expo-audio 是 Expo SDK 58 配套播放器（替代已废弃的 expo-av）。
 */

import { createAudioPlayer, setAudioModeAsync, setIsAudioActiveAsync, type AudioPlayer } from 'expo-audio';
import * as Speech from 'expo-speech';
import { getLocale } from '../i18n';
import { setRemoteTtsPlayer } from '../factory';
import { setSoothePlayer, playAudioFile } from './sootheSounds';
import { setAudioSessionImpl } from './audioSession';
import { setSystemTtsImpl } from '../voice/adapters/ttsAdapters';

let player: AudioPlayer | null = null;
let installed = false;
let uriDebug: ((u: string) => void) | null = null;
export function setUriDebug(cb: (u: string) => void): void { uriDebug = cb; }

/** 统一播放：source 为字符串 URL 或数字资源 ID */
async function playSource(source: string | number): Promise<void> {
  // 复用同一实例，换源前先 release 避免资源泄漏
  if (player) {
    try { player.remove(); } catch { /* ignore */ }
    player = null;
  }
  // PlayAndRecord + defaultToSpeaker（expo-audio 在 allowsRecording:true 下自动加）：
  // 音量正常且麦克风不被关，播报期 KWS 才有机会听到唤醒词。
  await setAudioModeAsync({
    playsInSilentMode: true,
    allowsRecording: true,
    interruptionMode: 'mixWithOthers',
  });
  // source 已是真实 file:// 路径（由 sootheSounds 用 Paths.bundle 拼出）
  const playUri = typeof source === 'number' ? String(source) : source;
  uriDebug?.(`play=${playUri}`);
  // 关键：激活音频会话（否则 setCategory 报 OSStatus 2003329396）
  try { await setIsAudioActiveAsync(true); } catch { /* ignore */ }
  player = createAudioPlayer({ uri: playUri });
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const sub = player!.addListener('playbackStatusUpdate', (status) => {
      if (settled) return;
      if (status.error) {
        settled = true;
        sub.remove();
        reject(new Error(`音频加载失败: ${status.error}`));
        return;
      }
      if (status.isLoaded && status.didJustFinish) {
        settled = true;
        sub.remove();
        resolve();
      }
    });
    player!.play();
  });
}

/** 系统 TTS（OS 自带，不依赖网络/API） */
async function systemSpeak(text: string): Promise<void> {
  const lang = getLocale().startsWith('en') ? 'en-US' : 'zh-CN';
  // 系统 TTS 播报也保持 PlayAndRecord + defaultToSpeaker，不关麦克风。
  try {
    await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true, interruptionMode: 'mixWithOthers' });
  } catch { /* ignore */ }
  return new Promise<void>((resolve) => {
    Speech.speak(text, {
      language: lang,
      onDone: () => resolve(),
      onError: (e) => { console.log('[TTS-ERR]', String(e)); resolve(); },
    });
  });
}

/** 安装播放器（幂等） */
export function installPlayers(): void {
  if (installed) return;
  installed = true;

  // 远程 TTS（字符串 URI）：用 react-native-sound 绝对路径播放，
  // 避开 expo-audio 在 iOS 16 上的 OSStatus 2003329396 / 超时问题
  setRemoteTtsPlayer(async (uri: string) => { await playAudioFile(uri); });
  // 静态安抚音（Metro 资源 ID）
  setSoothePlayer(async (source: string) => { await playSource(source); });
  // 系统 TTS 兜底
  setSystemTtsImpl(systemSpeak, async () => { await Speech.stop(); });

  // 音频会话（expo-audio 的 setAudioModeAsync 即音频焦点管理；record/playback 切换）
  setAudioSessionImpl({
    setCategory: async (opts) => {
      await setAudioModeAsync({
        playsInSilentMode: true,
        allowsRecording: opts.category === 'record' || opts.category === 'playAndRecord',
        // iOS 16 上 duckOthers/doNotMix 在 playAndRecord↔playback 切换时报
        // OSStatus 2003329396；统一用 mixWithOthers 最稳
        interruptionMode: 'mixWithOthers',
      });
    },
    setActive: async () => {
      // 必须带 allowsRecording，否则切回 Playback 把麦克风关掉（播报期 KWS 失效）
      await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true, interruptionMode: 'mixWithOthers' });
    },
  });
}

/** 停止当前播放（打断时也可调用） */
export async function stopPlayback(): Promise<void> {
  if (player) {
    try { player.pause(); player.remove(); } catch { /* ignore */ }
    player = null;
  }
  await Speech.stop();
}
