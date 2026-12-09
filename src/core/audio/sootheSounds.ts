/**
 * 静态安抚音（本地打包 MP3）：固定话术用预录制音频，不依赖网络/TTS 引擎。
 * 不看屏幕场景下，这是主 TTS 与系统 TTS 都故障时的最强兜底。
 *
 * 中英文各 6 条，按当前 locale 选择；原生播放器注入后即可播放。
 * Metro 需要静态 require，故这里显式列出所有资源（不能用变量拼路径）。
 */

import { getLocale } from '../i18n';
import { Platform } from 'react-native';
import Sound from 'react-native-sound';
import { Paths } from 'expo-file-system';
import { playWavFileViaAec3 } from './aec3';

export type SootheSoundKey =
  | 'llm.failed'    // 暂时想不出来
  | 'slow.llm'      // 让我想想
  | 'wake.ack'       // 我在（唤醒问候）
  | 'wake.stillThere'// 还在吗（挽留）
  | 'wake.bye';      // 先休息了（自动退下）

/** 确保 MP3 被 Metro 打包（require 字面量，资源本身不用于播放，播放用 bundle 真实路径） */
void [
  require('../../../assets/sounds/soothe_llm_failed_zh.mp3'),
  require('../../../assets/sounds/soothe_llm_failed_en.mp3'),
  require('../../../assets/sounds/soothe_slow_llm_zh.mp3'),
  require('../../../assets/sounds/soothe_slow_llm_en.mp3'),
  require('../../../assets/sounds/greeting_zh.mp3'),
  require('../../../assets/sounds/greeting_en.mp3'),
  require('../../../assets/sounds/still_there_zh.mp3'),
  require('../../../assets/sounds/still_there_en.mp3'),
  require('../../../assets/sounds/farewell_zh.mp3'),
  require('../../../assets/sounds/farewell_en.mp3'),
];

/** 静态资源映射：Metro require 必须是字面量 */
const SOURCES: Record<SootheSoundKey, { zh: string; en: string }> = {
  'llm.failed': {
    zh: 'bundle:soothe_llm_failed_zh.mp3',
    en: 'bundle:soothe_llm_failed_en.mp3',
  },
  'slow.llm': {
    zh: 'bundle:soothe_slow_llm_zh.mp3',
    en: 'bundle:soothe_slow_llm_en.mp3',
  },
  'wake.ack': {
    zh: 'bundle:greeting_zh.mp3',
    en: 'bundle:greeting_en.mp3',
  },
  'wake.stillThere': {
    zh: 'bundle:still_there_zh.mp3',
    en: 'bundle:still_there_en.mp3',
  },
  'wake.bye': {
    zh: 'bundle:farewell_zh.mp3',
    en: 'bundle:farewell_en.mp3',
  },
};

type Player = (source: string) => Promise<void>;
let player: Player | null = null;
let debugSound: ((m: string) => void) | null = null;
export function setSoundDebug(cb: (m: string) => void): void { debugSound = cb; }

export function setSoothePlayer(p: Player): void { player = p; }

// react-native-sound 用绝对路径加载（MAIN_BUNDLE 常量在 iOS 找不到）。
// 不在这里设 category：expo-audio 的 setAudioModeAsync 是会话唯一管理者
// （allowsRecording:true → PlayAndRecord + defaultToSpeaker，音量正常且麦克风常开）。
// 这里若再 setCategory 会覆盖会话、丢掉 defaultToSpeaker 导致音量变小。

/** 音频资源可能被放到两个位置：Xcode 资源引用 / sounds/，或 Metro bundle / assets/assets/sounds/ */
function candidatePaths(fileName: string): string[] {
  const base = Paths.bundle.uri.replace(/\/$/, '');
  // asset:/ 是 Android 专用 scheme；iOS 的 RNSound.prepare 用 NSURL 解析它会在
  // 原生层抛 NSException（igit getCharacters:range 越界）直接崩溃，不能作为 iOS 候选。
  const androidAsset = Platform.OS === 'android' ? [`asset:/sounds/${fileName}`] : [];
  return [
    ...androidAsset,
    `${base}/sounds/${fileName}`,                 // Xcode 资源文件夹引用（6 个唤醒/告别音）
    `${base}/assets/assets/sounds/${fileName}`,   // Metro require 打进 bundle 的资源
  ];
}

/** 依次尝试候选路径，第一个能加载并播放成功即 resolve */
function playFromCandidates(fileName: string, paths: string[]): Promise<void> {
  // 互斥：同一时刻只允许一个声音。新提示音开始前先停掉正在播的（TTS/上一条提示音），
  // 否则「让我想想」「正在识别」和回答会叠在一起。
  stopAudioFile();
  return new Promise((resolve, reject) => {
    const tryNext = (i: number) => {
      if (i >= paths.length) {
        debugSound?.(`ALL-LOAD-ERR ${fileName}`);
        reject(new Error(`音频加载失败: ${fileName}`));
        return;
      }
      const absPath = paths[i];
      debugSound?.(`try=${absPath}`);
      const s = new Sound(absPath, '', (err) => {
        if (err) {
          debugSound?.(`LOAD-ERR ${fileName}: ${err?.code ?? err?.message ?? String(err)}`);
          try { s.release(); } catch { /* ignore */ }
          tryNext(i + 1);
          return;
        }
        debugSound?.(`LOADED ${fileName} dur=${s.getDuration()}`);
        // 播放期间标记 currentSound：isAudioPlaying() 才能挡住麦克风把提示音喂给 ASR
        currentSound = s;
        s.play((success) => {
          if (currentSound === s) currentSound = null;
          try { s.release(); } catch { /* 已被 stopAudioFile 释放过 */ }
          debugSound?.(`PLAY-${success ? 'OK' : 'FAIL'} ${fileName}`);
          if (success) resolve();
          else tryNext(i + 1); // 播放失败也尝试下一个路径
        });
      });
    };
    tryNext(0);
  });
}

function playMainBundle(fileName: string): Promise<void> {
  return playFromCandidates(fileName, candidatePaths(fileName));
}

/** 当前正在播放的 Sound（用于 stopAudioFile 中断） */
let currentSound: Sound | null = null;
/** 设备是否正在播放声音（TTS 播报/提示音）：播放期间不把麦克风音频喂给 ASR，
 *  否则设备自己的播放声会被识别成乱码。KWS 不受影响，仍能唤醒打断。 */
export function isAudioPlaying(): boolean { return currentSound !== null; }
/** 停止当前文件播放（唤醒词打断时调用） */
export function stopAudioFile(): void {
  if (currentSound) {
    try { currentSound.stop(); currentSound.release(); } catch { /* ignore */ }
    currentSound = null;
  }
}

/** 用绝对路径播放任意音频文件（远程 TTS 写出的临时 wav） */
export async function playAudioFile(absPath: string): Promise<void> {
  // 互斥：新音频开始前停掉正在播的（提示音/上一段），保证同一时刻只有一个声音
  stopAudioFile();
  // aec3 激活时：用同一 AudioContext 播放并报告 far-end（时钟对齐，AEC3 才能消回声）
  if (await playWavFileViaAec3(absPath)) return;
  return new Promise((resolve, reject) => {
    debugSound?.(`playFile=${absPath}`);
    const s = new Sound(absPath, '', (err) => {
      if (err) { try { s.release(); } catch { /* ignore */ } reject(err); return; }
      currentSound = s;
      s.play((success) => {
        if (currentSound === s) currentSound = null;
        try { s.release(); } catch { /* 已被 stopAudioFile 释放过 */ }
        console.log('[TTS-DIAG] audio-play-end', 'success=' + success, 'file=' + absPath.split('/').pop());
        // 被 stop 中断（success=false）按正常结束处理，不当作错误
        if (success) resolve(); else resolve();
      });
    });
  });
}

export function isSootheSoundReady(key: SootheSoundKey): boolean {
  return !!SOURCES[key]; // react-native-sound 自加载，无需注入 player
}

/** 按当前语言播放静态安抚音；未注入播放器时静默失败 */
export async function playSootheSound(key: SootheSoundKey): Promise<void> {
  const pair = SOURCES[key];
  if (!pair) return;
  const raw = getLocale().startsWith('en') ? pair.en : pair.zh;
  const fileName = raw.replace('bundle:', '');
  if (debugSound) debugSound(`playMainBundle=${fileName}`);
  await playMainBundle(fileName);
}
