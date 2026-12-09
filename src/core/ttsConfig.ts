/**
 * TTS 配置（页面可配 + 持久化 + 响应式）
 * - poolSize: 连接池上限。懒创建，不是预建 N 条；来几段并发就开几条，最多 N 条。
 * - acquireTimeoutMs: 排队等待超时，超时返回 null 走 HTTP 兜底。
 * - maxWaiters: 排队上限，超出直接返回 null 走 HTTP 兜底，避免极端多段无限堆积。
 * - idleCloseMs: 连接空闲多久后自动关闭；stop() 会立即全关，不受此项影响。
 *
 * 默认值取真机连测 6 轮全部播报成功的那组（见 agents.md / docs/diagnostics）。
 * 配置变化即时生效：acquire() 每次读最新值，已建立的连接不会被强制重建。
 */
import { useEffect, useState } from 'react';
import { storage } from './storage';

const K_POOL = 'app.ttsPoolSize';
const K_TIMEOUT = 'app.ttsAcquireTimeoutMs';
const K_WAITERS = 'app.ttsMaxWaiters';
const K_IDLE = 'app.ttsIdleCloseMs';

type Listener = () => void;
const listeners = new Set<Listener>();

export interface TtsConfig {
  poolSize: number;
  acquireTimeoutMs: number;
  maxWaiters: number;
  idleCloseMs: number;
}

/** 连接池上限档位：默认 6（LLM 一次可吐 5 段，留 1 条余量） */
export const TTS_POOL_OPTIONS = [3, 4, 5, 6, 8];
/** 排队等待档位：默认 15s（冷握手 + 长文本合成可能 >5s） */
export const TTS_TIMEOUT_OPTIONS = [5000, 10000, 15000, 20000];
/** 排队上限档位：默认 6，与池子容量一致 */
export const TTS_WAITERS_OPTIONS = [3, 6, 9];
/** 空闲回收档位：默认 60s */
export const TTS_IDLE_OPTIONS = [30000, 60000, 120000];

const defaults: TtsConfig = {
  poolSize: 6,
  acquireTimeoutMs: 15000,
  maxWaiters: 6,
  idleCloseMs: 60000,
};

let current: TtsConfig = { ...defaults };
let loaded = false;

function notify(): void { listeners.forEach(l => l()); }

/** 读取正数配置，非法/缺失值回退默认 */
function pos(v: string | null, d: number): number {
  return v != null && !Number.isNaN(Number(v)) && Number(v) > 0 ? Number(v) : d;
}

export async function loadTtsConfig(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const [p, t, w, i] = await Promise.all([
    storage.getItem(K_POOL),
    storage.getItem(K_TIMEOUT),
    storage.getItem(K_WAITERS),
    storage.getItem(K_IDLE),
  ]);
  current = {
    poolSize: pos(p, defaults.poolSize),
    acquireTimeoutMs: pos(t, defaults.acquireTimeoutMs),
    maxWaiters: pos(w, defaults.maxWaiters),
    idleCloseMs: pos(i, defaults.idleCloseMs),
  };
  notify();
}

export function getTtsConfig(): TtsConfig { return { ...current }; }

export async function setTtsConfig(patch: Partial<TtsConfig>): Promise<void> {
  current = { ...current, ...patch };
  notify();
  try {
    if (patch.poolSize !== undefined) await storage.setItem(K_POOL, String(patch.poolSize));
    if (patch.acquireTimeoutMs !== undefined) await storage.setItem(K_TIMEOUT, String(patch.acquireTimeoutMs));
    if (patch.maxWaiters !== undefined) await storage.setItem(K_WAITERS, String(patch.maxWaiters));
    if (patch.idleCloseMs !== undefined) await storage.setItem(K_IDLE, String(patch.idleCloseMs));
  } catch { /* ignore */ }
}

export function onTtsConfigChange(cb: Listener): () => void { listeners.add(cb); return () => { listeners.delete(cb); }; }

export function useTtsConfig(): TtsConfig {
  const [v, setV] = useState(current);
  useEffect(() => {
    const fn = () => setV({ ...current });
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return v;
}
