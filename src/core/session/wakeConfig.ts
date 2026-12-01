/**
 * 唤醒超时配置（页面可配 + 持久化）。
 * 默认取 app.config.json 的 session 配置，用户可在设置页覆盖，存 AsyncStorage。
 */

import appConfig from '../../../app.config.json';
import { storage } from '../storage';
import { config } from '../../config';

const KEY_PROMPT = 'app.wakePromptMs';
const KEY_EXIT = 'app.wakeExitMs';

type Listener = () => void;
const listeners = new Set<Listener>();

const defaults = {
  promptMs: config.session?.wakePromptMs ?? (appConfig.session?.wakePromptMs ?? 8000),
  exitMs: config.session?.wakeExitMs ?? (appConfig.session?.wakeExitMs ?? 20000),
};

let current = { ...defaults };
let loaded = false;

function notify(): void { listeners.forEach(l => l()); }

/** 从持久化加载（App 启动时调用一次） */
export async function loadWakeConfig(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const [p, e] = await Promise.all([
    storage.getItem(KEY_PROMPT),
    storage.getItem(KEY_EXIT),
  ]);
  const options: number[] = (appConfig.session?.wakeOptionsMs ?? [10000, 15000, 20000, 30000]);
  const normalize = (saved: string | null, fallback: number): number => {
    const n = saved ? Number(saved) : NaN;
    return options.includes(n) ? n : fallback; // 旧值/非法值 → 默认，保证一定有选中
  };
  current = {
    promptMs: normalize(p, defaults.promptMs),
    exitMs: normalize(e, defaults.exitMs),
  };
  notify();
}

export function getWakeConfig(): { promptMs: number; exitMs: number } { return { ...current }; }

export async function setWakeConfig(promptMs: number, exitMs: number): Promise<void> {
  current = {
    promptMs: Math.max(1000, promptMs),
    exitMs: Math.max(1000, exitMs),
  };
  notify();
  await Promise.all([
    storage.setItem(KEY_PROMPT, String(current.promptMs)),
    storage.setItem(KEY_EXIT, String(current.exitMs)),
  ]);
}

export function onWakeConfigChange(cb: Listener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
