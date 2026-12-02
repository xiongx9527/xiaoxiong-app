/**
 * VAD 配置（页面可配 + 持久化 + 响应式）
 * - endpointMs: 说完话后连续静音多久提交（断句）
 * - sensitivity: 检测灵敏度（阈值余量，越高越灵敏）
 * - maxSpeechMs: 连续说话超过此时长强制提交（兜底）
 */
import { useEffect, useState } from 'react';
import { storage } from './storage';
import appConfig from '../../app.config.json';

const K_ENDPOINT = 'app.vadEndpointMs';
const K_SENS = 'app.vadSensitivity';
const K_MAX = 'app.vadMaxSpeechMs';
const K_FAIL_PROMPT = 'app.vadFailurePromptOn';

type Listener = () => void;
const listeners = new Set<Listener>();

export interface VadConfig {
  endpointMs: number;
  sensitivity: 'low' | 'medium' | 'high';
  maxSpeechMs: number;
  /** ASR 识别失败时是否播「没听清，请再说一遍」（默认开） */
  failurePromptEnabled: boolean;
}

/** 可选档位 */
export const VAD_ENDPOINT_OPTIONS = [200, 400, 600, 800, 1200];
export const VAD_SENSITIVITY_OPTIONS: VadConfig['sensitivity'][] = ['low', 'medium', 'high'];
export const VAD_MAX_OPTIONS = [10000, 15000, 20000, 30000];

const defaults: VadConfig = {
  endpointMs: (appConfig as { vad?: { endpointMs?: number } }).vad?.endpointMs ?? 600,
  sensitivity: (appConfig as { vad?: { sensitivity?: VadConfig['sensitivity'] } }).vad?.sensitivity ?? 'medium',
  maxSpeechMs: (appConfig as { vad?: { maxSpeechMs?: number } }).vad?.maxSpeechMs ?? 15000,
  failurePromptEnabled: (appConfig as { vad?: { failurePromptEnabled?: boolean } }).vad?.failurePromptEnabled ?? true,
};

let current: VadConfig = { ...defaults };
let loaded = false;

function notify(): void { listeners.forEach(l => l()); }

export async function loadVadConfig(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const [e, s, m, fp] = await Promise.all([
    storage.getItem(K_ENDPOINT),
    storage.getItem(K_SENS),
    storage.getItem(K_MAX),
    storage.getItem(K_FAIL_PROMPT),
  ]);
  current = {
    endpointMs: e ? Number(e) || defaults.endpointMs : defaults.endpointMs,
    sensitivity: (s === 'low' || s === 'high' ? s : defaults.sensitivity),
    maxSpeechMs: m ? Number(m) || defaults.maxSpeechMs : defaults.maxSpeechMs,
    failurePromptEnabled: fp === null ? defaults.failurePromptEnabled : fp === '1',
  };
  notify();
}

export function getVadConfig(): VadConfig { return { ...current }; }

/** 灵敏度 → 阈值余量（越低越灵敏：余量越小越容易判定有声） */
export function vadThresholdMargin(): number {
  return current.sensitivity === 'high' ? 80 : current.sensitivity === 'medium' ? 150 : 260;
}

export async function setVadConfig(patch: Partial<VadConfig>): Promise<void> {
  current = { ...current, ...patch };
  notify();
  try {
    if (patch.endpointMs !== undefined) await storage.setItem(K_ENDPOINT, String(patch.endpointMs));
    if (patch.sensitivity !== undefined) await storage.setItem(K_SENS, patch.sensitivity);
    if (patch.maxSpeechMs !== undefined) await storage.setItem(K_MAX, String(patch.maxSpeechMs));
    if (patch.failurePromptEnabled !== undefined) await storage.setItem(K_FAIL_PROMPT, patch.failurePromptEnabled ? '1' : '0');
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
