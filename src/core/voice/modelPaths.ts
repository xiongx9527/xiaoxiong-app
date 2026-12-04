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

/** 按句切分：标点 或 字数上限 触发，取先到者。播放仍由 TTS 队列严格按序串行。 */
const TTS_MAX_CHARS = 10; // 字数上限：没标点也按这个长度切，避免首播等太久
// 小数点占位符：保护 3.14 这类数字，避免把 "." 当句号切开（TTS 会读错）
const DOT = '\u0001';

/** 按句切分：标点或字数触发。处理英文标点、小数点、英文缩写、URL。 */
export function splitIntoSentences(buffer: string): {
  ready: string[];
  remaining: string;
} {
  const ready: string[] = [];
  // 1) 先把不该切分的 "." 保护起来：小数点、英文缩写、URL、域名
  const protectedText = buffer
    .replace(/(\d)\.(\d)/g, `$1${DOT}$2`)                       // 3.14
    .replace(/\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|U\.S|U\.K|a\.m|p\.m)\./gi,
      m => m.replace(/\./g, DOT))                                // 英文缩写
    .replace(/(https?:\/\/|www\.)\S+/gi, m => m.replace(/\./g, DOT)); // URL/域名

  // 2) 按标点切：尽量全——中文(，、；：。！？～·…—) + 英文(,;:!?.) + 波浪号/间隔号/省略号/破折号。
  //    小数点/缩写/URL 的 "." 已保护成占位符，剩下的 "." 都是句号，可直接切。
  const punct = '，,、；;：:！？!?。.～~·…—－';
  const re = new RegExp(`[^${punct}]+[${punct}]+`, 'g');
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(protectedText)) !== null) {
    const sentence = protectedText.slice(last, m.index + m[0].length).trim();
    if (sentence) ready.push(sentence.replace(new RegExp(DOT, 'g'), '.'));
    last = m.index + m[0].length;
  }
  let remaining = protectedText.slice(last);
  // 3) 字数兜底：剩余超过上限、还没遇到标点，按字数切一段送出（尽早播报）
  while ([...remaining].length > TTS_MAX_CHARS) {
    const chars = [...remaining];
    const chunk = chars.slice(0, TTS_MAX_CHARS).join('').replace(new RegExp(DOT, 'g'), '.');
    ready.push(chunk);
    remaining = chars.slice(TTS_MAX_CHARS).join('');
  }
  return { ready, remaining: remaining.replace(new RegExp(DOT, 'g'), '.') };
}
