/**
 * 通用重试工具（指数退避）：ASR / TTS 等网络/推理失败时使用。
 * 失败全部重试后仍失败则抛出最后一个错误，由调用方做安抚（TTS 播报提示）。
 */

export interface RetryOptions {
  retries?: number;        // 额外重试次数，默认 2
  baseDelayMs?: number;    // 退避基数，默认 500
  maxDelayMs?: number;     // 退避上限，默认 5000
  onAttempt?: (attempt: number, err: Error) => void;
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  opts: RetryOptions = {},
): Promise<T> {
  const retries = Math.max(0, Math.min(10, opts.retries ?? 2));
  const base = opts.baseDelayMs ?? 500;
  const max = opts.maxDelayMs ?? 5000;
  let last: Error | null = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (e) {
      last = e as Error;
      opts.onAttempt?.(attempt + 1, last);
      if (attempt < retries) {
        await new Promise<void>(r => setTimeout(() => r(), Math.min(max, base * Math.pow(2, attempt))));
      }
    }
  }
  throw last!;
}
