/**
 * VAD 配置（页面可配 + 持久化 + 响应式）
 * - endpointMs: 说完话后连续静音多久提交（断句）
 * - sensitivity: 检测灵敏度（一个档位同时决定 margin/底噪倍数/阈值下限，避免多个设置项功能重叠）
 * - maxSpeechMs: 连续说话超过此时长强制提交（兜底）
 */
import { useEffect, useState } from 'react';
import { storage } from './storage';
import appConfig from '../../app.config.json';

const K_ENDPOINT = 'app.vadEndpointMs';
const K_SENS = 'app.vadSensitivity';
const K_MAX = 'app.vadMaxSpeechMs';

type Listener = () => void;
const listeners = new Set<Listener>();

export interface VadConfig {
  endpointMs: number;
  sensitivity: 'low' | 'medium' | 'high';
  maxSpeechMs: number;
}

/** 端点静音档位：400/800ms 太短，人说话稍微停顿就断句、丢后半句，已去掉。从 1200ms 起步。 */
export const VAD_ENDPOINT_OPTIONS = [1200, 1600, 2000, 3000];
export const VAD_SENSITIVITY_OPTIONS: VadConfig['sensitivity'][] = ['low', 'medium', 'high'];
export const VAD_MAX_OPTIONS = [10000, 15000, 20000, 30000];

/** 灵敏度档位 → 阈值三元组（margin / 底噪倍数 / 下限加数）。高=更灵敏，低=更抗干扰。 */
const SENSITIVITY_PARAMS: Record<VadConfig['sensitivity'], { margin: number; noiseFactor: number; floor: number }> = {
  high: { margin: 80, noiseFactor: 2.0, floor: 30 },
  medium: { margin: 150, noiseFactor: 2.4, floor: 50 },
  low: { margin: 260, noiseFactor: 2.8, floor: 80 },
};

const defaults: VadConfig = {
  endpointMs: (appConfig as { vad?: { endpointMs?: number } }).vad?.endpointMs ?? 1200,
  sensitivity: (appConfig as { vad?: { sensitivity?: VadConfig['sensitivity'] } }).vad?.sensitivity ?? 'medium',
  maxSpeechMs: (appConfig as { vad?: { maxSpeechMs?: number } }).vad?.maxSpeechMs ?? 15000,
};

let current: VadConfig = { ...defaults };
let loaded = false;

function notify(): void { listeners.forEach(l => l()); }

export async function loadVadConfig(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const [e, s, m] = await Promise.all([
    storage.getItem(K_ENDPOINT),
    storage.getItem(K_SENS),
    storage.getItem(K_MAX),
  ]);
  current = {
    endpointMs: e ? Number(e) || defaults.endpointMs : defaults.endpointMs,
    sensitivity: (s === 'low' || s === 'high' ? s : defaults.sensitivity),
    maxSpeechMs: m ? Number(m) || defaults.maxSpeechMs : defaults.maxSpeechMs,
  };
  notify();
}

export function getVadConfig(): VadConfig { return { ...current }; }

/** 灵敏度 → 阈值三元组（margin / 底噪倍数 / 下限加数） */
export function getVadThresholdParams(): { margin: number; noiseFactor: number; floor: number } {
  const p = SENSITIVITY_PARAMS[current.sensitivity];
  return { ...p };
}
/** 保留旧接口给其它调用方（目前只有 vad.ts 用 getVadThresholdParams，此函数兼容用） */
export function vadThresholdMargin(): number {
  return SENSITIVITY_PARAMS[current.sensitivity].margin;
}

export async function setVadConfig(patch: Partial<VadConfig>): Promise<void> {
  current = { ...current, ...patch };
  notify();
  try {
    if (patch.endpointMs !== undefined) await storage.setItem(K_ENDPOINT, String(patch.endpointMs));
    if (patch.sensitivity !== undefined) await storage.setItem(K_SENS, patch.sensitivity);
    if (patch.maxSpeechMs !== undefined) await storage.setItem(K_MAX, String(patch.maxSpeechMs));
  } catch { /* ignore */ }
}

export function onVadConfigChange(cb: Listener): () => void { listeners.add(cb); return () => { listeners.delete(cb); }; }

export function useVadConfig(): VadConfig {
  const [v, setV] = useState(current);
  useEffect(() => {
    const fn = () => setV({ ...current });
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return v;
}
