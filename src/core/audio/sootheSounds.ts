/**
 * 静态安抚音（本地打包 MP3）：固定话术用预录制音频，不依赖网络/TTS 引擎。
 * 不看屏幕场景下，这是主 TTS 与系统 TTS 都故障时的最强兜底。
 *
 * 中英文各 6 条，按当前 locale 选择；原生播放器注入后即可播放。
 * Metro 需要静态 require，故这里显式列出所有资源（不能用变量拼路径）。
 */

import { getLocale } from '../i18n';

export type SootheSoundKey =
  | 'asr.failed'    // 没听清，请再说一遍
  | 'llm.failed'    // 暂时想不出来
  | 'tts.failed'    // 播报出问题
  | 'slow.llm'      // 让我想想
  | 'slow.asr'      // 正在识别
  | 'slow.tts';     // 马上说给你听

/** 静态资源映射：Metro require 必须是字面量 */
const SOURCES: Record<SootheSoundKey, { zh: number; en: number }> = {
  'asr.failed': {
    zh: require('../../../assets/sounds/soothe_asr_failed_zh.mp3'),
    en: require('../../../assets/sounds/soothe_asr_failed_en.mp3'),
  },
  'llm.failed': {
    zh: require('../../../assets/sounds/soothe_llm_failed_zh.mp3'),
    en: require('../../../assets/sounds/soothe_llm_failed_en.mp3'),
  },
  'tts.failed': {
    zh: require('../../../assets/sounds/soothe_tts_failed_zh.mp3'),
    en: require('../../../assets/sounds/soothe_tts_failed_en.mp3'),
  },
  'slow.llm': {
    zh: require('../../../assets/sounds/soothe_slow_llm_zh.mp3'),
    en: require('../../../assets/sounds/soothe_slow_llm_en.mp3'),
  },
  'slow.asr': {
    zh: require('../../../assets/sounds/soothe_slow_asr_zh.mp3'),
    en: require('../../../assets/sounds/soothe_slow_asr_en.mp3'),
  },
  'slow.tts': {
    zh: require('../../../assets/sounds/soothe_slow_tts_zh.mp3'),
    en: require('../../../assets/sounds/soothe_slow_tts_en.mp3'),
  },
};

type Player = (source: number) => Promise<void>;
let player: Player | null = null;

export function setSoothePlayer(p: Player): void { player = p; }

export function isSootheSoundReady(key: SootheSoundKey): boolean {
  return !!player && !!SOURCES[key];
}

/** 按当前语言播放静态安抚音；未注入播放器时静默失败 */
export async function playSootheSound(key: SootheSoundKey): Promise<void> {
  if (!player) return;
  const pair = SOURCES[key];
  if (!pair) return;
  const source = getLocale().startsWith('en') ? pair.en : pair.zh;
  await player(source);
}
