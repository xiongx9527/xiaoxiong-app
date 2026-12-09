/**
 * 本地文件缓存管理：统计占用 + 清理。
 *
 * 两类缓存：
 * - prompt：提示音 TTS 缓存（document/tts-prompt-*.wav）。删掉后下次用到会重新合成，
 *   属于「可再生成」数据，清理安全。
 * - temp：语音临时文件（cache/asr-*.wav、tts-http-*.wav、tts-stream-*.wav）。
 *   正常播完/上传完会即时删除，这里主要是异常退出留下的残留。
 *
 * 不碰用户数据（历史对话 SQLite、设置、背景图等）。
 */
import { Paths, File, Directory } from 'expo-file-system';
import { deleteAsync } from 'expo-file-system/legacy';

export type CacheKind = 'prompt' | 'temp';

export interface CacheStat {
  kind: CacheKind;
  bytes: number;
  files: number;
}

const PROMPT_PREFIX = 'tts-prompt-';
const TEMP_PREFIXES = ['asr-', 'tts-http-', 'tts-stream-'];
/** 清理临时文件时跳过最近 10 秒内修改的：只保护「正在播放/上传」的极短窗口 */
const TEMP_KEEP_MS = 10 * 1000;

function listFiles(dir: Directory): File[] {
  try {
    return dir.list().filter((e): e is File => e instanceof File && e.exists);
  } catch {
    return [];
  }
}

function isPromptFile(f: File): boolean {
  return f.name.startsWith(PROMPT_PREFIX) && f.name.endsWith('.wav');
}

function isTempFile(f: File): boolean {
  return f.name.endsWith('.wav') && TEMP_PREFIXES.some(p => f.name.startsWith(p));
}

/** 当前缓存占用（同步，文件数量少，直接读元数据） */
export function getCacheStats(): CacheStat[] {
  const prompt = listFiles(Paths.document).filter(isPromptFile);
  const temp = listFiles(Paths.cache).filter(isTempFile);
  return [
    { kind: 'prompt', bytes: prompt.reduce((n, f) => n + (f.size || 0), 0), files: prompt.length },
    { kind: 'temp', bytes: temp.reduce((n, f) => n + (f.size || 0), 0), files: temp.length },
  ];
}

/** 清理缓存，返回删除的文件数 */
export function clearCache(kind: CacheKind | 'all'): number {
  let removed = 0;
  const now = Date.now();
  const remove = (files: File[], skipRecentMs = 0) => {
    for (const f of files) {
      try {
        if (skipRecentMs && f.modificationTime && now - f.modificationTime < skipRecentMs) continue;
        f.delete();
        removed++;
      } catch { /* 单个文件删除失败不影响其余 */ }
    }
  };
  if (kind === 'prompt' || kind === 'all') remove(listFiles(Paths.document).filter(isPromptFile));
  if (kind === 'temp' || kind === 'all') remove(listFiles(Paths.cache).filter(isTempFile), TEMP_KEEP_MS);
  return removed;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 删除单个临时 WAV（播完/传完即删，从源头避免缓存膨胀） */
export function deleteTempFile(uri: string): void {
  try {
    const name = uri.split('/').pop() ?? '';
    if (!name.endsWith('.wav') || !TEMP_PREFIXES.some(p => name.startsWith(p))) return;
    // 用 legacy deleteAsync：同步 File.delete() 在文件刚被播放器打开时会静默失败
    void deleteAsync(uri, { idempotent: true })
      .catch(e => console.log('[CACHE] del-FAIL', name, (e as Error)?.message));
  } catch (e) {
    console.log('[CACHE] del-THROW', uri, (e as Error)?.message);
  }
}
