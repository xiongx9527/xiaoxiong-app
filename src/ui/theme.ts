/**
 * 主题：dark（现有 App 的深色效果，默认）/ light。
 * 偏好持久化；组件通过 useTheme() 订阅切换。
 */

import { useEffect, useState } from 'react';
import { storage } from '../core/storage';

export type ThemeMode = 'dark' | 'light';

export interface ThemeTokens {
  bg: string;
  bgTop: string;
  accent: string;
  accentRgb: string;
  speaking: string;
  text: string;
  textDim: string;
  textMuted: string;
  cardBg: string;
  cardBorder: string;
  border: string;
  orbCore: string;
  gearBg: string;
}

export const THEMES: Record<ThemeMode, ThemeTokens> = {
  dark: {
    bg: '#0f1220',
    bgTop: 'rgba(108,140,255,0.18)',
    accent: '#6c8cff',
    accentRgb: '108,140,255',
    speaking: '#5cd6b2',
    text: '#dfe5ff',
    textDim: '#9aa1bd',
    textMuted: '#8b91ab',
    cardBg: 'rgba(255,255,255,0.045)',
    cardBorder: 'rgba(255,255,255,0.07)',
    border: 'rgba(255,255,255,0.1)',
    orbCore: '#0f1220',
    gearBg: 'rgba(255,255,255,0.05)',
  },
  light: {
    bg: '#f5f7fb',
    bgTop: 'rgba(108,140,255,0.12)',
    accent: '#4a6fe3',
    accentRgb: '74,111,227',
    speaking: '#1f9e7a',
    text: '#1a2140',
    textDim: '#5a6484',
    textMuted: '#7a849f',
    cardBg: 'rgba(255,255,255,0.85)',
    cardBorder: 'rgba(20,30,60,0.08)',
    border: 'rgba(20,30,60,0.1)',
    orbCore: '#ffffff',
    gearBg: 'rgba(20,30,60,0.05)',
  },
};

let currentMode: ThemeMode = 'dark';
const listeners = new Set<() => void>();

export function getThemeMode(): ThemeMode { return currentMode; }
export function getTheme(): ThemeTokens { return THEMES[currentMode]; }

export async function initTheme(): Promise<ThemeMode> {
  try {
    const saved = await storage.getItem('app.theme');
    if (saved === 'dark' || saved === 'light') currentMode = saved;
  } catch {
    // 读取失败保持默认深色；写在 setTheme 时落 AsyncStorage
  }
  return currentMode;
}

export async function setTheme(mode: ThemeMode): Promise<void> {
  // 先落盘再改内存：保证重启/更新后偏好不丢
  await storage.setItem('app.theme', mode);
  currentMode = mode;
  listeners.forEach(fn => fn());
}

export function useTheme(): { mode: ThemeMode; tokens: ThemeTokens } {
  const [mode, setMode] = useState<ThemeMode>(currentMode);
  useEffect(() => {
    const fn = () => setMode(currentMode);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return { mode, tokens: THEMES[mode] };
}

/** 兼容旧引用：保留命名导出 */
export const theme = THEMES.dark;
