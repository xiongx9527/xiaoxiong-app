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

/** 按句切分：只按标点切（首段5字由 session 层单独切，之后无字数限制）。播放严格按序串行。 */
// 小数点占位符：保护 3.14 这类数字，避免把 "." 当句号切开（TTS 会读错）
const DOT = '\u0001';

/**
 * 按句末标点断句（。！？.!?），逗号等句中停顿不切——切太碎会产生很多段，段间合成等待导致播报停顿长。
 * 小数点必须保护：数字之间的 "." 不是句号，"23.5" 切开后 TTS 会读成「二十三 五」。
 * 返回 [完整句..., 剩余不完整片段]，调用方把最后一段留在 buffer 等后续增量。
 */
export function splitEndSentences(text: string): string[] {
  const protectedText = text.replace(/(\d)\.(\d)/g, `$1${DOT}$2`);
  const parts = protectedText.match(/[^。！？.!?\n]+[。！？.!?\n]?/g);
  return parts?.map(s => s.trim().split(DOT).join('.')).filter(Boolean)
    ?? (text.trim() ? [text.trim()] : []);
}

/**
 * 首段按字数切分时的切点：不能切在数字/小数点中间。
 * 「温度是7.9度」按 5 字切会变成「温度是7.」+「9度」，播报读成「七点…九度」。
 * 遇到切点在数字串内部（含小数点）就往前退，退到安全位置为止。
 */
export function firstSegmentCut(chars: string[], want: number): number {
  let cut = Math.min(want, chars.length);
  const isDigit = (c: string | undefined) => !!c && /[0-9]/.test(c);
  while (
    cut > 1 &&
    (chars[cut - 1] === '.' || chars[cut] === '.' || (isDigit(chars[cut - 1]) && isDigit(chars[cut])))
  ) {
    cut -= 1;
  }
  return cut;
}

/** 按句切分：只按标点。处理英文标点、小数点、英文缩写、URL。 */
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
  const remaining = protectedText.slice(last);
  // 不再按字数切：首段5字已由 session 切出，之后完全按句子（标点）来
  return { ready, remaining: remaining.replace(new RegExp(DOT, 'g'), '.') };
}
