/**
 * AEC3 回声消除方案已放弃（平台 AEC/软件 AEC3 均无法满足「不压音量 + 播报期唤醒」，
 * 见项目记忆）。保留桩函数，让旧调用点无需改动；全部为 no-op。
 *
 * 不再 import react-native-audio-api / react-native-aec3：
 * 前者在 RN 0.88 + AGP 9 下 prefab 构建失败，且方案已废弃。
 */

/** 本模块是否真正启用：永远 false */
export function isAec3Active(): boolean { return false; }

/** 诊断：AEC3 是否 lock */
export function getAec3Diag(): string { return 'off'; }

/** 启动 AEC3 麦克风采集：不可用 */
export async function startAec3Mic(_onPcm: (pcm: Int16Array) => void): Promise<boolean> { return false; }

/** 用同一 AudioContext 播放 TTS PCM：不可用 */
export async function playTtsPcm(_samples: Int16Array, _sampleRate: number): Promise<boolean> { return false; }

/** 用同一 AudioContext 播放 WAV：不可用 */
export async function playWavFileViaAec3(_absPath: string): Promise<boolean> { return false; }

/** 打断/清空播放队列：no-op */
export function stopPlaybackEcho(): void {}

/** 停止 AEC3 麦克风采集：no-op */
export async function stopAec3Mic(): Promise<void> {}
