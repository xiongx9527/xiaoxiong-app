/**
 * 自动退下开关：控制唤醒后无响应是否自动播「还在吗」→「再见」并退下。
 * 默认开启；关闭用于调试（唤醒后一直保持听态，不自动退下）。
 * 持久化 + 响应式（照 aecConfig 模式）。
 */
import { useEffect, useState } from 'react';
import { storage } from './storage';
import appConfig from '../../app.config.json';

const KEY = 'app.autoExitEnabled';
type Listener = () => void;
const listeners = new Set<Listener>();
let enabled = (appConfig as { autoExit?: { enabled?: boolean } }).autoExit?.enabled ?? true;
let loaded = false;
function notify(): void { listeners.forEach(fn => fn()); }

export async function loadAutoExitConfig(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const v = await storage.getItem(KEY);
  if (v !== null) enabled = v === '1';
  notify();
}

export function isAutoExitEnabled(): boolean { return enabled; }

export async function setAutoExitEnabled(on: boolean): Promise<void> {
  enabled = on;
  notify();
  try { await storage.setItem(KEY, on ? '1' : '0'); } catch { /* ignore */ }
}

export function onAutoExitChange(cb: Listener): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function useAutoExit(): boolean {
  const [v, setV] = useState(enabled);
  useEffect(() => {
    const fn = () => setV(enabled);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return v;
}
