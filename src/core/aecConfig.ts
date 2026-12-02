/**
 * AEC（回声消除）配置：控制播报期间是否保持麦克风采集。
 *
 * iOS 系统默认做 AEC（PlayAndRecord + 默认 mode），无需原生模块。
 * 本开关决定播报期间是否保持麦克风采集：
 * - 开启：保持 playAndRecord，系统 AEC 生效，可插话（VAD 高阈值过滤残留回声）
 * - 关闭：切 playback 并暂停采集（默认，维持原行为）
 *
 * 默认关闭，持久化 + 响应式（照 vadConfig/thinkConfig 模式）。
 */
import { useEffect, useState } from 'react';
import { storage } from './storage';
import appConfig from '../../app.config.json';

const KEY = 'app.aecEnabled';
type Listener = () => void;
const listeners = new Set<Listener>();
let enabled = (appConfig as { aec?: { enabled?: boolean } }).aec?.enabled ?? false;
let loaded = false;
function notify(): void { listeners.forEach(l => l()); }

export async function loadAecConfig(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const v = await storage.getItem(KEY);
  if (v !== null) enabled = v === '1';
  notify();
}

export function isAecEnabled(): boolean { return enabled; }

export async function setAecEnabled(on: boolean): Promise<void> {
  enabled = on;
  notify();
  try { await storage.setItem(KEY, on ? '1' : '0'); } catch { /* ignore */ }
}

export function onAecChange(cb: Listener): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function useAec(): boolean {
  const [v, setV] = useState(enabled);
  useEffect(() => {
    const fn = () => setV(enabled);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return v;
}
