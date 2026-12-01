/**
 * 字体大小配置（页面可配 + 持久化 + 响应式订阅）。
 * 所有字号 = 设计 token 字号 × scale，避免散落硬编码。
 */

import { useEffect, useState } from 'react';
import { storage } from './storage';
import appConfig from '../../app.config.json';

const KEY = 'app.fontScale';
const KEY_COLOR = 'app.fontColor';
const KEY_WEIGHT = 'app.fontWeight';

type Listener = () => void;
const listeners = new Set<Listener>();

const defaults = {
  scale: (appConfig as { font?: { scale?: number } }).font?.scale ?? 1,
  options: (appConfig as { font?: { options?: number[] } }).font?.options ?? [0.85, 1, 1.15, 1.3],
};

let current = defaults.scale;
let loaded = false;

function notify(): void { listeners.forEach(l => l()); }

/** App 启动时加载一次 */
export async function loadFontConfig(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const saved = await storage.getItem(KEY);
  if (saved) current = Number(saved) || defaults.scale;
  const fc = await storage.getItem(KEY_COLOR);
  if (fc && fc in FONT_COLORS) fontColor = fc;
  const fw = await storage.getItem(KEY_WEIGHT);
  if (fw && fw in FONT_WEIGHTS) fontWeight = fw;
  notify();
}

export function getFontScale(): number { return current; }

/** 字号计算：设计字号 × 当前缩放 */
export function fs(size: number): number { return Math.round(size * current * 100) / 100; }

export async function setFontScale(scale: number): Promise<void> {
  current = scale;
  notify();
  await storage.setItem(KEY, String(scale));
}

export function onFontScaleChange(cb: Listener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export const FONT_SCALE_OPTIONS = defaults.options;

/** 预设文字颜色（key → 色值），默认跟随主题 */
export const FONT_COLORS: Record<string, string | null> = {
  theme: null,        // 跟随主题
  warm: '#ffe8c8',    // 暖白
  mint: '#c8ffe8',    // 薄荷
  sky: '#c8e4ff',     // 天蓝
  rose: '#ffd0e0',    // 粉
};
export const FONT_COLOR_KEYS = Object.keys(FONT_COLORS);

/** 预设字体粗细 */
export const FONT_WEIGHTS: Record<string, '300' | '400' | '600' | '700'> = {
  thin: '300', normal: '400', medium: '600', bold: '700',
};
export const FONT_WEIGHT_KEYS = Object.keys(FONT_WEIGHTS);
let fontWeight: string = (appConfig as { font?: { weight?: string } }).font?.weight ?? 'normal';
export function getFontWeightKey(): string { return fontWeight; }
export function getFontWeight(): '300' | '400' | '600' | '700' { return FONT_WEIGHTS[fontWeight] ?? '400'; }
export async function setFontWeight(key: string): Promise<void> {
  fontWeight = key;
  notify();
  await storage.setItem(KEY_WEIGHT, key);
}

let fontColor: string = (appConfig as { font?: { color?: string } }).font?.color ?? 'theme';

export function getFontColorKey(): string { return fontColor; }
export function getFontColor(): string | null { return FONT_COLORS[fontColor] ?? null; }

export async function setFontColor(key: string): Promise<void> {
  fontColor = key;
  notify();
  await storage.setItem(KEY_COLOR, key);
}

/** 响应式 hook：字体缩放变化时触发组件重渲染 */
export function useFontScale(): number {
  const [scale, setScale] = useState(current);
  useEffect(() => {
    const fn = () => setScale(current);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return scale;
}
