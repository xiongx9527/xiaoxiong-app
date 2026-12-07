/**
 * LLM 提示配置（页面可配 + 持久化 + 响应式）：
 * - slowPromptEnabled：慢提示「让我想想」开关（默认开）
 * - errorPromptEnabled：出错提示「暂时想不出来」开关（默认开）
 * - slowPromptMs：完成识别→开始吐字的慢提示阈值
 * - llmTimeoutMs：LLM 整体超时
 */
import { useEffect, useState } from 'react';
import { storage } from './storage';
import { config } from '../config';

const K_SLOW_ON = 'app.llmSlowPromptOn';
const K_ERR_ON = 'app.llmErrorPromptOn';
const K_SLOW_MS = 'app.llmSlowPromptMs';
const K_TIMEOUT = 'app.llmTimeoutMs';

/** 可选档位 */
export const LLM_SLOW_OPTIONS = [3000, 6000, 10000, 15000];
export const LLM_TIMEOUT_OPTIONS = [15000, 30000, 45000, 60000, 75000, 90000];

type Listener = () => void;
const listeners = new Set<Listener>();
function notify(): void { listeners.forEach(l => l()); }

interface LlmPromptConfig {
  slowPromptEnabled: boolean;
  errorPromptEnabled: boolean;
  slowPromptMs: number;
  llmTimeoutMs: number;
}

let current: LlmPromptConfig = {
  slowPromptEnabled: true,
  errorPromptEnabled: true,
  slowPromptMs: config.slowPromptMs?.llm ?? 6000,
  llmTimeoutMs: config.llmTimeoutMs ?? 45000,
};
let loaded = false;

export async function loadLlmConfig(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const [slowOn, errOn, slowMs, timeout] = await Promise.all([
    storage.getItem(K_SLOW_ON),
    storage.getItem(K_ERR_ON),
    storage.getItem(K_SLOW_MS),
    storage.getItem(K_TIMEOUT),
  ]);
  current = {
    slowPromptEnabled: slowOn === null ? true : slowOn === '1',
    errorPromptEnabled: errOn === null ? true : errOn === '1',
    slowPromptMs: slowMs ? (Number(slowMs) || current.slowPromptMs) : current.slowPromptMs,
    llmTimeoutMs: timeout ? (Number(timeout) || current.llmTimeoutMs) : current.llmTimeoutMs,
  };
  notify();
}

export function getLlmConfig(): LlmPromptConfig { return { ...current }; }

export async function setLlmConfig(patch: Partial<LlmPromptConfig>): Promise<void> {
  current = { ...current, ...patch };
  notify();
  try {
    if (patch.slowPromptEnabled !== undefined) await storage.setItem(K_SLOW_ON, patch.slowPromptEnabled ? '1' : '0');
    if (patch.errorPromptEnabled !== undefined) await storage.setItem(K_ERR_ON, patch.errorPromptEnabled ? '1' : '0');
    if (patch.slowPromptMs !== undefined) await storage.setItem(K_SLOW_MS, String(patch.slowPromptMs));
    if (patch.llmTimeoutMs !== undefined) await storage.setItem(K_TIMEOUT, String(patch.llmTimeoutMs));
  } catch { /* ignore */ }
}

export function onLlmConfigChange(cb: Listener): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function useLlmConfig(): LlmPromptConfig {
  const [v, setV] = useState(current);
  useEffect(() => {
    const fn = () => setV({ ...current });
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return v;
}
