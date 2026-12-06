/**
 * 历史对话显示开关（页面可配 + 持久化 + 响应式）。
 * 首页左侧常驻显示历史对话列表；设置页可开关是否显示。
 */
import { useEffect, useState } from 'react';
import { storage } from './storage';
import appConfig from '../../app.config.json';

const KEY = 'app.historyVisible';
const KEY_DAYS = 'app.historyDays';
export const HISTORY_DAY_OPTIONS = [1, 3, 7, 15, 30];
type Listener = () => void;
const listeners = new Set<Listener>();
let visible = true; // 默认显示
let days = (appConfig as { history?: { days?: number } }).history?.days ?? 3; // 近 N 天

function notify(): void { listeners.forEach(l => l()); }

export async function loadHistoryConfig(): Promise<void> {
  const [v, d] = await Promise.all([
    storage.getItem(KEY),
    storage.getItem(KEY_DAYS),
  ]);
  visible = v === null ? true : v === '1';
  if (d && HISTORY_DAY_OPTIONS.includes(Number(d))) days = Number(d);
  notify();
}

export function getHistoryDays(): number { return days; }

export async function setHistoryDays(d: number): Promise<void> {
  days = d;
  notify();
  try { await storage.setItem(KEY_DAYS, String(d)); } catch { /* ignore */ }
}

export function useHistoryDays(): number {
  const [v, setV] = useState(days);
  useEffect(() => {
    const fn = () => setV(days);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return v;
}

export function isHistoryVisible(): boolean { return visible; }

export async function setHistoryVisible(v: boolean): Promise<void> {
  visible = v;
  notify();
  try { await storage.setItem(KEY, v ? '1' : '0'); } catch { /* ignore */ }
}

export function onHistoryChange(cb: Listener): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function useHistoryVisible(): boolean {
  const [v, setV] = useState(visible);
  useEffect(() => {
    const fn = () => setV(visible);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return v;
}
