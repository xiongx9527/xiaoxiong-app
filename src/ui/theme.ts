/**
 * 主题：4 套配色（default 蓝紫 / purple 紫粉 / teal 青蓝 / amber 橙红），
 * 配色参照 app-product。偏好持久化；组件通过 useTheme() 订阅切换。
 */

import { useEffect, useState } from 'react';
import { storage } from '../core/storage';
import { getFontColor, getFontWeight, onFontScaleChange } from '../core/fontConfig';

export type ThemeMode = 'default' | 'purple' | 'teal' | 'amber' | 'rose' | 'ocean' | 'green' | 'gold';

export interface ThemeTokens {
  bg: string;
  bgTop: string;
  accent: string;
  accent2: string;
  accentRgb: string;
  speaking: string;
  warning: string;
  online: string;
  error: string;
  text: string;
  textDim: string;
  textMuted: string;
  cardBg: string;
  cardBorder: string;
  border: string;
  orbCore: string;
  gearBg: string;
  fontWeight: '300' | '400' | '600' | '700';
}

/** 每套主题的原始配色（来自 app-product） */
export const THEME_COLORS: Record<ThemeMode, { accent: string; accent2: string; accentRgb: string; bgBase: string; bgGlow: string }> = {
  default: { accent: '#6c8cff', accent2: '#8a6cff', accentRgb: '108,140,255', bgBase: '#0f1220', bgGlow: 'rgba(108,140,255,0.18)' },
  purple: { accent: '#a06bff', accent2: '#ff6bd0', accentRgb: '160,107,255', bgBase: '#140f20', bgGlow: 'rgba(160,107,255,0.20)' },
  teal: { accent: '#39d3c0', accent2: '#5b8cff', accentRgb: '57,211,192', bgBase: '#0b1418', bgGlow: 'rgba(57,211,192,0.16)' },
  amber: { accent: '#ffb24c', accent2: '#ff6b6b', accentRgb: '255,178,76', bgBase: '#1a130c', bgGlow: 'rgba(255,178,76,0.16)' },
  rose: { accent: '#ff6b9d', accent2: '#ffb38a', accentRgb: '255,107,157', bgBase: '#1f0f16', bgGlow: 'rgba(255,107,157,0.16)' },
  ocean: { accent: '#4f8cff', accent2: '#5ce1e6', accentRgb: '79,140,255', bgBase: '#0a121f', bgGlow: 'rgba(79,140,255,0.16)' },
  green: { accent: '#4ec98a', accent2: '#9be8cd', accentRgb: '78,201,138', bgBase: '#0b1712', bgGlow: 'rgba(78,201,138,0.16)' },
  gold: { accent: '#c9a063', accent2: '#ffb454', accentRgb: '201,160,99', bgBase: '#1a150c', bgGlow: 'rgba(201,160,99,0.16)' },
};

function withAlpha(hex: string, alpha: number): string {
  if (!hex.startsWith('#') || hex.length !== 7) return hex;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

function buildTokens(mode: ThemeMode): ThemeTokens {
  const c = THEME_COLORS[mode];
  const custom = getFontColor();
  return {
    bg: c.bgBase,
    bgTop: c.bgGlow,
    accent: c.accent,
    accent2: c.accent2,
    accentRgb: c.accentRgb,
    speaking: c.accent,
    warning: '#ffb24c',
    online: '#4ec98a',
    error: '#ff6b6b',
    text: custom ?? '#e8eaf6',
    textDim: custom ? withAlpha(custom, 0.78) : '#9aa1bd',
    textMuted: custom ? withAlpha(custom, 0.6) : '#8b91ab',
    fontWeight: getFontWeight(),
    cardBg: 'rgba(255,255,255,0.045)',
    cardBorder: 'rgba(255,255,255,0.07)',
    border: 'rgba(255,255,255,0.1)',
    orbCore: c.bgBase,
    gearBg: 'rgba(255,255,255,0.05)',
  };
}

export const THEMES: Record<ThemeMode, ThemeTokens> = {
  default: buildTokens('default'),
  purple: buildTokens('purple'),
  teal: buildTokens('teal'),
  amber: buildTokens('amber'),
  rose: buildTokens('rose'),
  ocean: buildTokens('ocean'),
  green: buildTokens('green'),
  gold: buildTokens('gold'),
};

let currentMode: ThemeMode = 'default';
const listeners = new Set<() => void>();

export function getThemeMode(): ThemeMode { return currentMode; }
export function getTheme(): ThemeTokens { return THEMES[currentMode]; }

export async function initTheme(): Promise<ThemeMode> {
  try {
    const saved = await storage.getItem('app.theme');
    if (saved && saved in THEMES) {
      currentMode = saved as ThemeMode;
      listeners.forEach(fn => fn()); // 通知订阅者，否则 useTheme 内 mode 仍是 default，主题不生效
    }
  } catch {
    // 读取失败保持默认
  }
  return currentMode;
}

export async function setTheme(mode: ThemeMode): Promise<void> {
  await storage.setItem('app.theme', mode);
  currentMode = mode;
  listeners.forEach(fn => fn());
}

export function useTheme(): { mode: ThemeMode; tokens: ThemeTokens } {
  const [mode, setMode] = useState<ThemeMode>(currentMode);
  const [, force] = useState(0);
  useEffect(() => {
    const fn = () => setMode(currentMode);
    // 注册前主题可能已变（如 initTheme 异步完成早于本组件挂载）：先同步一次，避免错过通知一直用默认主题
    fn();
    listeners.add(fn);
    const offFont = onFontScaleChange(() => force(v => v + 1)); // 字体颜色变化也刷新 tokens
    return () => { listeners.delete(fn); offFont(); };
  }, []);
  // 动态构建：字体颜色变化时重新读取 getFontColor()，覆盖 text token
  return { mode, tokens: buildTokens(mode) };
}

/** 兼容旧引用 */
export const theme = THEMES.default;
