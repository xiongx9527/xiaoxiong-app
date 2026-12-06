/**
 * 背景设置（页面可配 + 持久化 + 响应式）：纯色 / 微光渐变。
 * 背景色随主题（bgBase/bgGlow），这里只控制是否显示顶部微光。
 */

import { useEffect, useState } from 'react';
import { storage } from './storage';
import appConfig from '../../app.config.json';

const KEY = 'app.bgMode';
const KEY_IMG = 'app.bgImage';
const KEY_IMG_THUMB = 'app.bgImageThumb'; // 小缩略图（设置页显示用，避免小 Image 反复解码大图）
const KEY_INTENSITY = 'app.bgIntensity';
export type BgMode = 'solid' | 'glow' | 'gradient';
export type GlowIntensity = 'subtle' | 'normal' | 'strong';

type Listener = () => void;
const listeners = new Set<Listener>();

const defaultMode: BgMode = (appConfig as { background?: { mode?: BgMode } }).background?.mode ?? 'solid';
let current: BgMode = defaultMode;
let bgImage: string | null = null;
let bgThumb: string | null = null;
let intensity: GlowIntensity = (appConfig as { background?: { intensity?: GlowIntensity } }).background?.intensity ?? 'normal';
let loaded = false;

function notify(): void { listeners.forEach(l => l()); }

export async function loadBgConfig(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const saved = await storage.getItem(KEY);
  if (saved === 'solid' || saved === 'glow' || saved === 'gradient') current = saved;
  bgImage = await storage.getItem(KEY_IMG);
  bgThumb = await storage.getItem(KEY_IMG_THUMB);
  // 兼容旧数据：只有原图没有缩略图时，缩略图回退用原图
  if (bgImage && !bgThumb) bgThumb = bgImage;
  const si = await storage.getItem(KEY_INTENSITY);
  if (si === 'subtle' || si === 'normal' || si === 'strong') intensity = si;
  notify();
}

export function getBgMode(): BgMode { return current; }

export function getBgImage(): string | null { return bgImage; }
/** 缩略图（设置页用）；无缩略图时回退原图 */
export function getBgThumb(): string | null { return bgThumb ?? bgImage; }
export function getGlowIntensity(): GlowIntensity { return intensity; }
export function glowOpacity(): number {
  return intensity === 'subtle' ? 0.35 : intensity === 'strong' ? 1 : 0.7;
}
export async function setGlowIntensity(v: GlowIntensity): Promise<void> {
  intensity = v;
  notify();
  await storage.setItem(KEY_INTENSITY, v);
}

/** 把 base64 图片转为 data URI（存 AsyncStorage，重装不丢）；缩略图闪动由 useBgImage + memo 组件解决，不改存储方式 */
function toDataUri(input: string): string {
  if (input.startsWith('data:')) return input;
  return `data:image/jpeg;base64,${input}`;
}

/** 存原图 + 小缩略图两份：原图给主界面背景，缩略图给设置页，避免小 Image 反复解码大图 */
export async function setBgImage(uri: string | null, thumbUri?: string | null): Promise<void> {
  const saved = uri ? toDataUri(uri) : null;
  const savedThumb = thumbUri ? toDataUri(thumbUri) : saved; // 没传缩略图就回退原图
  bgImage = saved;
  bgThumb = savedThumb;
  notify();
  try {
    if (saved) {
      await storage.setItem(KEY_IMG, saved);
      if (savedThumb) await storage.setItem(KEY_IMG_THUMB, savedThumb);
    } else {
      await storage.removeItem(KEY_IMG);
      await storage.removeItem(KEY_IMG_THUMB);
    }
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

/** 背景图的响应式 hook：直接订阅 bgConfig，避免设置页自己存一份 state 造成选图时序闪烁 */
export function useBgImage(): string | null {
  const [img, setImg] = useState(bgImage);
  useEffect(() => {
    const fn = () => setImg(bgImage);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return img;
}


/** 缩略图的响应式 hook（设置页专用） */
export function useBgThumb(): string | null {
  const [img, setImg] = useState(getBgThumb());
  useEffect(() => {
    const fn = () => setImg(getBgThumb());
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return img;
}
