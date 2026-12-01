/**
 * 背景设置（页面可配 + 持久化 + 响应式）：纯色 / 微光渐变。
 * 背景色随主题（bgBase/bgGlow），这里只控制是否显示顶部微光。
 */

import { useEffect, useState } from 'react';
import { storage } from './storage';
import { Paths } from 'expo-file-system';
import appConfig from '../../app.config.json';

const KEY = 'app.bgMode';
const KEY_IMG = 'app.bgImage';
const KEY_INTENSITY = 'app.bgIntensity';
export type BgMode = 'solid' | 'glow' | 'gradient';
export type GlowIntensity = 'subtle' | 'normal' | 'strong';

type Listener = () => void;
const listeners = new Set<Listener>();

const defaultMode: BgMode = (appConfig as { background?: { mode?: BgMode } }).background?.mode ?? 'solid';
let current: BgMode = defaultMode;
let bgImage: string | null = null;
let intensity: GlowIntensity = (appConfig as { background?: { intensity?: GlowIntensity } }).background?.intensity ?? 'normal';
let loaded = false;

function notify(): void { listeners.forEach(l => l()); }

export async function loadBgConfig(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const saved = await storage.getItem(KEY);
  if (saved === 'solid' || saved === 'glow' || saved === 'gradient') current = saved;
  bgImage = await storage.getItem(KEY_IMG);
  const si = await storage.getItem(KEY_INTENSITY);
  if (si === 'subtle' || si === 'normal' || si === 'strong') intensity = si;
  notify();
}

export function getBgMode(): BgMode { return current; }

export function getBgImage(): string | null { return bgImage; }
export function getGlowIntensity(): GlowIntensity { return intensity; }
export function glowOpacity(): number {
  return intensity === 'subtle' ? 0.35 : intensity === 'strong' ? 1 : 0.7;
}
export async function setGlowIntensity(v: GlowIntensity): Promise<void> {
  intensity = v;
  notify();
  await storage.setItem(KEY_INTENSITY, v);
}

/** 把 base64 图片转为可直接显示的 data URI（存 AsyncStorage，重装不丢） */
function toDataUri(input: string): string {
  if (input.startsWith('data:')) return input;
  if (input.startsWith('file://') || input.startsWith('content://')) return input;
  return `data:image/jpeg;base64,${input}`;
}

export async function setBgImage(uri: string | null): Promise<void> {
  const saved = uri ? toDataUri(uri) : null;
  bgImage = saved;
  notify();
  try {
    if (saved) await storage.setItem(KEY_IMG, saved);
    else await storage.removeItem(KEY_IMG);
  } catch (e) {
    console.log('[bgConfig] save failed', String(e));
  }
}

export async function setBgMode(mode: BgMode): Promise<void> {
  current = mode;
  notify();
  await storage.setItem(KEY, mode);
}

export function onBgModeChange(cb: Listener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useBgMode(): BgMode {
  const [mode, setMode] = useState(current);
  useEffect(() => {
    const fn = () => setMode(current);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return mode;
}
