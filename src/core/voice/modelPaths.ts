/**
 * 模型路径解析：屏蔽 iOS / Android 差异。
 *
 * 策略（来自方案）：
 * - KWS 模型常驻包内（体积小、必须唤醒即可用）；
 * - ASR / TTS / LLM 模型首次使用时按需下载到 Documents / Files 目录，用绝对路径加载；
 * - 业务侧只调用 resolveModelPath('asr' | 'tts' | 'llm' | 'kws')，不自己拼平台路径。
 */

import { Platform } from 'react-native';
import { Paths } from 'expo-file-system';
import { modelRoot } from '../../config';

export type ModelKind = 'kws' | 'vad' | 'asr' | 'tts' | 'llm';

const BUNDLED: Partial<Record<ModelKind, string>> = {
  // KWS 常驻包内，约 3.3MB（zipformer KWS）或更小（openWakeWord ~100KB）
  kws: Platform.OS === 'ios' ? 'kws' : 'file:///android_asset/models/kws',
  vad: Platform.OS === 'ios' ? 'vad' : 'file:///android_asset/models/vad',
};

const DOWNLOADED: Record<ModelKind, string> = {
  kws: 'kws',
  vad: 'vad',
  asr: 'asr',
  tts: 'tts',
  llm: 'llm',
};

/**
 * 解析模型根目录的绝对路径。
 * 实际项目中可把 Documents/Files 的真实路径原生模块返回后注入这里。
 */
export function resolveModelPath(kind: ModelKind, name?: string): string {
  const bundled = BUNDLED[kind];
  let base: string;
  if (Platform.OS === 'ios' && (kind === 'kws' || kind === 'vad')) {
    // 内置模型在 app bundle 根目录的子目录里；原生层直接拼路径，需给绝对路径
    const bundle = (Paths.bundle?.uri ?? '').replace(/\/$/, '');
    base = bundle ? `${bundle}/${bundled ?? kind}` : (bundled ?? kind);
  } else {
    base = bundled ?? `${modelRoot()}/${DOWNLOADED[kind]}`;
  }
  return name ? `${base}/${name}` : base;
}

/** 按句切分：把 LLM 输出切成可独立 TTS 的句子 */
export function splitIntoSentences(buffer: string): {
  ready: string[];
  remaining: string;
} {
  const ready: string[] = [];
  // 中英文句末标点
  const re = /[^。！？.!?]+[。！？.!?]+/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(buffer)) !== null) {
    const sentence = buffer.slice(last, m.index + m[0].length).trim();
    if (sentence) ready.push(sentence);
    last = m.index + m[0].length;
  }
  return { ready, remaining: buffer.slice(last) };
}
