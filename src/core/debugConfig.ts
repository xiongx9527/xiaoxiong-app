/** 调试模式配置（默认关闭，持久化 + 响应式） */
import { useEffect, useState } from 'react';
import { storage } from './storage';
import appConfig from '../../app.config.json';

const KEY = 'app.debugMode';
type Listener = () => void;
const listeners = new Set<Listener>();
let debug = (appConfig as { debug?: { enabled?: boolean } }).debug?.enabled ?? false;
let loaded = false;
function notify(): void { listeners.forEach(l => l()); }

export async function loadDebug(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const v = await storage.getItem(KEY);
  if (v !== null) debug = v === '1';
  notify();
}
export function isDebug(): boolean { return debug; }
export async function setDebug(on: boolean): Promise<void> {
  debug = on;
  notify();
  try { await storage.setItem(KEY, on ? '1' : '0'); } catch {}
}
export function onDebugChange(cb: Listener): () => void { listeners.add(cb); return () => { listeners.delete(cb); }; }
export function useDebug(): boolean {
  const [v, setV] = useState(debug);
  useEffect(() => { const fn = () => setV(debug); listeners.add(fn); return () => { listeners.delete(fn); }; }, []);
  return v;
}
