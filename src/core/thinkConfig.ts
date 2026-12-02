/**
 * 深度思考（推理链）配置：默认关闭，持久化 + 响应式。
 *
 * 对齐 app-product 的 voice.builtin.think：
 * - 开启：LLM 请求带 think=true，模型返回 reasoning_content，界面显示「思考」框
 * - 关闭：不请求思考链，思考框不显示
 *
 * 仅推理模型（如 deepseek-flash）有效，普通模型忽略。
 */
import { useEffect, useState } from 'react';
import { storage } from './storage';
import appConfig from '../../app.config.json';

const KEY = 'app.deepThink';
type Listener = () => void;
const listeners = new Set<Listener>();
let enabled = (appConfig as { llm?: { think?: boolean } }).llm?.think ?? false;
let loaded = false;
function notify(): void { listeners.forEach(l => l()); }

export async function loadThink(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const v = await storage.getItem(KEY);
  if (v !== null) enabled = v === '1';
  notify();
}

export function isThinkEnabled(): boolean { return enabled; }

export async function setThinkEnabled(on: boolean): Promise<void> {
  enabled = on;
  notify();
  try { await storage.setItem(KEY, on ? '1' : '0'); } catch { /* ignore */ }
}

export function onThinkChange(cb: Listener): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function useThink(): boolean {
  const [v, setV] = useState(enabled);
  useEffect(() => {
    const fn = () => setV(enabled);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return v;
}
