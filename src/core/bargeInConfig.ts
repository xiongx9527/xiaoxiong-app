/**
 * 插话开关：控制思考/回答过程中是否用 VAD 检测用户说话并排队处理。
 * - AEC（aecConfig）管音频层回声消除，也是播报期间插话的前置条件
 * - 本开关管业务层：播报/思考期间是否接受插话；播报期间插话需两者同时开启
 * 默认开启，持久化 + 响应式（照 aecConfig 模式）。
 */
import { useEffect, useState } from 'react';
import { storage } from './storage';
import appConfig from '../../app.config.json';

const KEY = 'app.bargeInEnabled';
const KEY_QUEUE = 'app.bargeInQueueLength';
/** 队列长度选项（超出的插话丢弃最早的） */
export const BARGE_IN_QUEUE_OPTIONS = [3, 5, 8, 10] as const;
type Listener = () => void;
const listeners = new Set<Listener>();
let enabled = (appConfig as { bargeIn?: { enabled?: boolean } }).bargeIn?.enabled ?? true;
let queueLength = (appConfig as { bargeIn?: { queueLength?: number } }).bargeIn?.queueLength ?? 5;
let loaded = false;
function notify(): void { listeners.forEach(l => l()); }

export async function loadBargeInConfig(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const [v, q] = await Promise.all([
    storage.getItem(KEY),
    storage.getItem(KEY_QUEUE),
  ]);
  if (v !== null) enabled = v === '1';
  if (q !== null) {
    const n = Number(q);
    if (BARGE_IN_QUEUE_OPTIONS.includes(n as typeof BARGE_IN_QUEUE_OPTIONS[number])) queueLength = n;
  }
  notify();
}

export function isBargeInEnabled(): boolean { return enabled; }
export function getBargeInQueueLength(): number { return queueLength; }

export async function setBargeInEnabled(on: boolean): Promise<void> {
  enabled = on;
  notify();
  try { await storage.setItem(KEY, on ? '1' : '0'); } catch { /* ignore */ }
}

export async function setBargeInQueueLength(n: number): Promise<void> {
  if (!BARGE_IN_QUEUE_OPTIONS.includes(n as typeof BARGE_IN_QUEUE_OPTIONS[number])) return;
  queueLength = n;
  notify();
  try { await storage.setItem(KEY_QUEUE, String(n)); } catch { /* ignore */ }
}

export function onBargeInChange(cb: Listener): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function useBargeIn(): boolean {
  const [v, setV] = useState(enabled);
  useEffect(() => {
    const fn = () => setV(enabled);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return v;
}
