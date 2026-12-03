/**
 * VAD 配置（页面可配 + 持久化 + 响应式）
 * - endpointMs: 说完话后连续静音多久提交（断句）
 * - sensitivity: 检测灵敏度（阈值余量，越高越灵敏）
 * - maxSpeechMs: 连续说话超过此时长强制提交（兜底）
 * - noiseFactor: 起始阈值的底噪倍数 max(noiseFloor*noiseFactor + margin, margin+floor)
 * - thresholdFloor: 阈值下限的 margin 加数（底噪极低时防止阈值过低）
 */
import { useEffect, useState } from 'react';
import { storage } from './storage';
import appConfig from '../../app.config.json';

const K_ENDPOINT = 'app.vadEndpointMs';
const K_SENS = 'app.vadSensitivity';
const K_MAX = 'app.vadMaxSpeechMs';
const K_FAIL_PROMPT = 'app.vadFailurePromptOn';
const K_NOISE_FACTOR = 'app.vadNoiseFactor';
const K_FLOOR = 'app.vadThresholdFloor';

type Listener = () => void;
const listeners = new Set<Listener>();

export interface VadConfig {
  endpointMs: number;
  sensitivity: 'low' | 'medium' | 'high';
  maxSpeechMs: number;
  /** ASR 识别失败时是否播「没听清，请再说一遍」（默认开） */
  failurePromptEnabled: boolean;
  /** 起始阈值的底噪倍数（越高越不容易被外界人声触发，但轻声也更难识别） */
  noiseFactor: number;
  /** 阈值下限的 margin 加数（底噪极低时防止阈值过低） */
  thresholdFloor: number;
}

/** 可选档位 */
/** 端点静音档位：400/800ms 太短，人说话稍微停顿就断句、丢后半句，已去掉。
 *  从 1200ms 起步，给句内停顿留余量。 */
export const VAD_ENDPOINT_OPTIONS = [1200, 1600, 2000, 3000];
export const VAD_SENSITIVITY_OPTIONS: VadConfig['sensitivity'][] = ['low', 'medium', 'high'];
export const VAD_MAX_OPTIONS = [10000, 15000, 20000, 30000];
export const VAD_NOISE_FACTOR_OPTIONS = [2, 2.4, 2.8, 3.2];
export const VAD_FLOOR_OPTIONS = [30, 50, 80];

const defaults: VadConfig = {
  endpointMs: (appConfig as { vad?: { endpointMs?: number } }).vad?.endpointMs ?? 1200,
  sensitivity: (appConfig as { vad?: { sensitivity?: VadConfig['sensitivity'] } }).vad?.sensitivity ?? 'medium',
  maxSpeechMs: (appConfig as { vad?: { maxSpeechMs?: number } }).vad?.maxSpeechMs ?? 15000,
  failurePromptEnabled: (appConfig as { vad?: { failurePromptEnabled?: boolean } }).vad?.failurePromptEnabled ?? true,
  noiseFactor: (appConfig as { vad?: { noiseFactor?: number } }).vad?.noiseFactor ?? 2.5,
  thresholdFloor: (appConfig as { vad?: { thresholdFloor?: number } }).vad?.thresholdFloor ?? 30,
};

let current: VadConfig = { ...defaults };
let loaded = false;

function notify(): void { listeners.forEach(l => l()); }

export async function loadVadConfig(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const [e, s, m, fp, nf, fl] = await Promise.all([
    storage.getItem(K_ENDPOINT),
    storage.getItem(K_SENS),
    storage.getItem(K_MAX),
    storage.getItem(K_FAIL_PROMPT),
    storage.getItem(K_NOISE_FACTOR),
    storage.getItem(K_FLOOR),
  ]);
  current = {
    endpointMs: e ? Number(e) || defaults.endpointMs : defaults.endpointMs,
    sensitivity: (s === 'low' || s === 'high' ? s : defaults.sensitivity),
    maxSpeechMs: m ? Number(m) || defaults.maxSpeechMs : defaults.maxSpeechMs,
    failurePromptEnabled: fp === null ? defaults.failurePromptEnabled : fp === '1',
    noiseFactor: nf && VAD_NOISE_FACTOR_OPTIONS.includes(Number(nf)) ? Number(nf) : defaults.noiseFactor,
    thresholdFloor: fl && VAD_FLOOR_OPTIONS.includes(Number(fl)) ? Number(fl) : defaults.thresholdFloor,
  };
  notify();
}

export function getVadConfig(): VadConfig { return { ...current }; }

/** 灵敏度 → 阈值余量（越低越灵敏：余量越小越容易判定有声） */
export function vadThresholdMargin(): number {
  return current.sensitivity === 'high' ? 80 : current.sensitivity === 'medium' ? 150 : 260;
}
/** 起始阈值参数：底噪倍数 + 下限加数（可调，默认 2.8 / 50） */
export function getVadThresholdParams(): { noiseFactor: number; floor: number } {
  return { noiseFactor: current.noiseFactor, floor: current.thresholdFloor };
}

export async function setVadConfig(patch: Partial<VadConfig>): Promise<void> {
  current = { ...current, ...patch };
  notify();
  try {
    if (patch.endpointMs !== undefined) await storage.setItem(K_ENDPOINT, String(patch.endpointMs));
    if (patch.sensitivity !== undefined) await storage.setItem(K_SENS, patch.sensitivity);
    if (patch.maxSpeechMs !== undefined) await storage.setItem(K_MAX, String(patch.maxSpeechMs));
    if (patch.failurePromptEnabled !== undefined) await storage.setItem(K_FAIL_PROMPT, patch.failurePromptEnabled ? '1' : '0');
    if (patch.noiseFactor !== undefined) await storage.setItem(K_NOISE_FACTOR, String(patch.noiseFactor));
    if (patch.thresholdFloor !== undefined) await storage.setItem(K_FLOOR, String(patch.thresholdFloor));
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
