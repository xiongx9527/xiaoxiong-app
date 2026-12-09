/**
 * 提示音合成方式配置（页面可配 + 持久化 + 响应式）
 * - enabled=false（默认）：提示音用预录 MP3（「我在」「让我想想」等），零延迟、不依赖网络。
 * - enabled=true：提示音改用 TTS 合成，音色与主播报一致，但需要联网合成、略有延迟。
 *
 * 只影响 playPrompt 的 auto 模式；显式指定 mp3/tts 的调用不受影响。
 */
import { useEffect, useState } from 'react';
import { storage } from './storage';

const K_ENABLED = 'app.promptTtsEnabled';
type Listener = () => void;
const listeners = new Set<Listener>();

export interface PromptTtsConfig {
  enabled: boolean;
}

const defaults: PromptTtsConfig = { enabled: false };

let current: PromptTtsConfig = { ...defaults };
let loaded = false;

function notify(): void { listeners.forEach(l => l()); }

export async function loadPromptTtsConfig(): Promise<void> {
  if (loaded) return;
  loaded = true;
  try {
    const v = await storage.getItem(K_ENABLED);
    current = { enabled: v === '1' };
  } catch { /* 读取失败保持默认 */ }
  notify();
}

export function getPromptTtsConfig(): PromptTtsConfig { return { ...current }; }

export async function setPromptTtsConfig(patch: Partial<PromptTtsConfig>): Promise<void> {
  current = { ...current, ...patch };
  notify();
  try {
    if (patch.enabled !== undefined) await storage.setItem(K_ENABLED, patch.enabled ? '1' : '0');
  } catch { /* ignore */ }
}

export function onPromptTtsConfigChange(cb: Listener): () => void { listeners.add(cb); return () => { listeners.delete(cb); }; }

export function usePromptTtsConfig(): PromptTtsConfig {
  const [v, setV] = useState(current);
  useEffect(() => {
    const fn = () => setV({ ...current });
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return v;
}
