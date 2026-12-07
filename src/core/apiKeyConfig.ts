/**
 * API Key 配置（设置页可填 + SecureStore 持久化 + 响应式）：
 * - 敏感信息，存 SecureStore（不落明文 AsyncStorage）
 * - 留空 = 使用 app.config.json / 编译时注入的默认值
 * - getApiKey() 会优先读这里，改完对所有接口（ASR/LLM/TTS/MCP）即时生效
 */
import { useEffect, useState } from 'react';
import * as SecureStore from 'expo-secure-store';

const K_API_KEY = 'app.apiKey';
type Listener = () => void;
const listeners = new Set<Listener>();
function notify(): void { listeners.forEach(l => l()); }

let current = '';
let loaded = false;

/** 运行时覆盖值（空=用默认） */
export function getApiKeyOverride(): string { return current; }

export async function loadApiKeyConfig(): Promise<void> {
  if (loaded) return;
  loaded = true;
  current = (await SecureStore.getItemAsync(K_API_KEY).catch(() => null)) ?? '';
  notify();
}

/** 设置覆盖值；传空字符串=恢复默认 */
export async function setApiKeyValue(value: string): Promise<void> {
  const next = (value ?? '').trim();
  current = next;
  if (next) await SecureStore.setItemAsync(K_API_KEY, next).catch(() => undefined);
  else await SecureStore.deleteItemAsync(K_API_KEY).catch(() => undefined);
  notify();
}

export function onApiKeyChange(cb: Listener): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function useApiKeyValue(): string {
  const [v, setV] = useState(current);
  useEffect(() => {
    const fn = () => setV(current);
    listeners.add(fn);
    void loadApiKeyConfig();
    return () => { listeners.delete(fn); };
  }, []);
  return v;
}
