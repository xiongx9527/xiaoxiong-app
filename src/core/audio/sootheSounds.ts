/**
 * 静态安抚音（本地打包 MP3）：固定话术用预录制音频，不依赖网络/TTS 引擎。
 * 不看屏幕场景下，这是主 TTS 与系统 TTS 都故障时的最强兜底。
 *
 * 中英文各 6 条，按当前 locale 选择；原生播放器注入后即可播放。
 * Metro 需要静态 require，故这里显式列出所有资源（不能用变量拼路径）。
 */

import { getLocale } from '../i18n';
import Sound from 'react-native-sound';
import { Paths } from 'expo-file-system';

export type SootheSoundKey =
  | 'asr.failed'    // 没听清，请再说一遍
  | 'llm.failed'    // 暂时想不出来
  | 'tts.failed'    // 播报出问题
  | 'slow.llm'      // 让我想想
  | 'slow.asr'      // 正在识别
  | 'slow.tts'      // 马上说给你听
  | 'wake.ack'       // 我在（唤醒问候）
  | 'wake.stillThere'// 还在吗（挽留）
  | 'wake.bye';      // 先休息了（自动退下）

/** 确保 MP3 被 Metro 打包（require 字面量，资源本身不用于播放，播放用 bundle 真实路径） */
void [
  require('../../../assets/sounds/soothe_asr_failed_zh.mp3'),
  require('../../../assets/sounds/soothe_asr_failed_en.mp3'),
  require('../../../assets/sounds/soothe_llm_failed_zh.mp3'),
  require('../../../assets/sounds/soothe_llm_failed_en.mp3'),
  require('../../../assets/sounds/soothe_tts_failed_zh.mp3'),
  require('../../../assets/sounds/soothe_tts_failed_en.mp3'),
  require('../../../assets/sounds/soothe_slow_llm_zh.mp3'),
  require('../../../assets/sounds/soothe_slow_llm_en.mp3'),
  require('../../../assets/sounds/soothe_slow_asr_zh.mp3'),
  require('../../../assets/sounds/soothe_slow_asr_en.mp3'),
  require('../../../assets/sounds/soothe_slow_tts_zh.mp3'),
  require('../../../assets/sounds/soothe_slow_tts_en.mp3'),
  require('../../../assets/sounds/greeting_zh.mp3'),
  require('../../../assets/sounds/greeting_en.mp3'),
  require('../../../assets/sounds/still_there_zh.mp3'),
  require('../../../assets/sounds/still_there_en.mp3'),
  require('../../../assets/sounds/farewell_zh.mp3'),
  require('../../../assets/sounds/farewell_en.mp3'),
];

/** 静态资源映射：Metro require 必须是字面量 */
const SOURCES: Record<SootheSoundKey, { zh: string; en: string }> = {
  'asr.failed': {
    zh: 'bundle:soothe_asr_failed_zh.mp3',
    en: 'bundle:soothe_asr_failed_en.mp3',
  },
  'llm.failed': {
    zh: 'bundle:soothe_llm_failed_zh.mp3',
    en: 'bundle:soothe_llm_failed_en.mp3',
  },
  'tts.failed': {
    zh: 'bundle:soothe_tts_failed_zh.mp3',
    en: 'bundle:soothe_tts_failed_en.mp3',
  },
  'slow.llm': {
    zh: 'bundle:soothe_slow_llm_zh.mp3',
    en: 'bundle:soothe_slow_llm_en.mp3',
  },
  'slow.asr': {
    zh: 'bundle:soothe_slow_asr_zh.mp3',
    en: 'bundle:soothe_slow_asr_en.mp3',
  },
  'slow.tts': {
    zh: 'bundle:soothe_slow_tts_zh.mp3',
    en: 'bundle:soothe_slow_tts_en.mp3',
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

// react-native-sound 直接从 app bundle 根目录播放（Sound.MAIN_BUNDLE）
Sound.setCategory('Playback', true);
function playMainBundle(fileName: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // 用绝对路径加载：MAIN_BUNDLE 常量在 iOS 上找不到，拼 Paths.bundle.uri + /sounds/
    const absPath = `${Paths.bundle.uri}/sounds/${fileName}`;
    debugSound?.(`try=${absPath}`);
    const s = new Sound(absPath, '', (err) => {
      if (err) {
        debugSound?.(`LOAD-ERR ${fileName}: ${err?.code ?? err?.message ?? String(err)}`);
        reject(err);
        return;
      }
      debugSound?.(`LOADED ${fileName} dur=${s.getDuration()}`);
      s.play((success) => {
        s.release();
        debugSound?.(`PLAY-${success ? 'OK' : 'FAIL'} ${fileName}`);
        if (success) resolve(); else reject(new Error('播放失败'));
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
