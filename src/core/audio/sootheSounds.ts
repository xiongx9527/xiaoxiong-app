/**
 * 静态安抚音（本地打包 MP3）：固定话术用预录制音频，不依赖网络/TTS 引擎。
 * 不看屏幕场景下，这是主 TTS 与系统 TTS 都故障时的最强兜底。
 *
 * 文件放在 assets/sounds/，由 App 打包进 bundle；这里只存资源映射与播放器接口。
 * 固定话术才适合静态音频（动态正文仍需 TTS）。
 */

export type SootheSoundKey =
  | 'asr.failed'    // 没听清，请再说一遍
  | 'llm.failed'    // 暂时想不出来
  | 'tts.failed'    // 播报出问题
  | 'slow.llm'      // 让我想想
  | 'slow.asr'      // 正在识别
  | 'slow.tts';     // 马上说给你听

/** 资源名 → 本地文件路径（实际文件需放入 assets/sounds/） */
const SOUND_FILES: Record<SootheSoundKey, string> = {
  'asr.failed': 'soothe_asr_failed.mp3',
  'llm.failed': 'soothe_llm_failed.mp3',
  'tts.failed': 'soothe_tts_failed.mp3',
  'slow.llm': 'soothe_slow_llm.mp3',
  'slow.asr': 'soothe_slow_asr.mp3',
  'slow.tts': 'soothe_slow_tts.mp3',
};

/** 原生播放器注入（同 ApiTts 的播放器接口） */
type Player = (uri: string) => Promise<void>;
let player: Player | null = null;

export function setSoothePlayer(p: Player): void { player = p; }

export function isSootheSoundReady(key: SootheSoundKey): boolean {
  return !!player && !!SOUND_FILES[key];
}

/** 播放静态安抚音；未注入播放器时静默失败 */
export async function playSootheSound(key: SootheSoundKey): Promise<void> {
  if (!player) return;
  const file = SOUND_FILES[key];
  await player(`assets/sounds/${file}`);
}
