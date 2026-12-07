/**
 * MCP 端点配置（设置页可配 + 持久化 + 响应式）：
 * - mcpUrl 为空字符串 = 使用 app.config.json 的默认值（即「使用默认」）
 * - 非空 = 覆盖地址（可包含实例 slug，如 https://host/mcp/default/）
 *
 * 改完后需让 MCP 会话重连才生效（见 reconnectMcp），下一轮对话自动用新地址。
 */
import { useEffect, useState } from 'react';
import { storage } from './storage';
import { config, API_BASE, getApiKey } from '../config';

const K_MCP_URL = 'app.mcpPath';

type Listener = () => void;
const listeners = new Set<Listener>();
function notify(): void { listeners.forEach(l => l()); }

/** 默认 path（app.config.json 的 mcp.path，如 /mcp/） */
export function getDefaultMcpPath(): string {
  return config.mcp?.path ?? '/mcp/';
}
/** 默认完整地址 = API_BASE + path */
export function getDefaultMcpUrl(): string {
  return config.mcp?.url ?? `${API_BASE}${getDefaultMcpPath()}`;
}
/** 当前生效 path：覆盖值优先，空则用默认 */
export function getMcpPath(): string {
  return current.trim() || getDefaultMcpPath();
}
/** 当前生效完整地址 = API_BASE + path */
export function getMcpUrl(): string {
  const p = getMcpPath();
  return `${API_BASE}${p.startsWith('/') ? p : '/' + p}`;
}
/** 原始覆盖值（空=使用默认） */
export function getMcpUrlOverride(): string { return current; }

/** 实例信息（GET /mcp/instances 返回） */
export interface McpInstance {
  slug: string;
  name: string;
  description?: string;
}
/** 拉取可用实例列表。填了 API Key 才带鉴权头；失败返回空数组（不抛错）。 */
export async function fetchMcpInstances(timeoutMs = 8000): Promise<McpInstance[]> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const key = getApiKey(config.mcp?.apiKey);
      const headers: Record<string, string> = {};
      if (key) headers.Authorization = `Bearer ${key}`;
      const res = await fetch(`${API_BASE}/mcp/instances`, { signal: ctrl.signal, headers });
      if (!res.ok) return [];
      const data = await res.json() as { instances?: McpInstance[] };
      return Array.isArray(data.instances) ? data.instances : [];
    } finally {
      clearTimeout(timer);
    }
  } catch { return []; }
}
/** 用实例 slug 拼 MCP path：/mcp/{slug}/（设置页草稿填 path，host 由 API_BASE 提供） */
export function buildMcpPathForInstance(slug: string): string {
  const clean = slug.trim();
  return `/mcp/${clean}/`;
}

let current = '';
let loaded = false;

export async function loadMcpConfig(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const v = await storage.getItem(K_MCP_URL).catch(() => null);
  current = v ?? '';
  notify();
}

/** 设置覆盖地址；传空字符串=恢复默认 */
export async function setMcpUrl(url: string): Promise<void> {
  const next = (url ?? '').trim();
  current = next;
  await storage.setItem(K_MCP_URL, next).catch(() => undefined);
  notify();
}

export function onMcpConfigChange(cb: Listener): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** 响应式 hook：返回 { override, effective, isDefault } */
export function useMcpConfig(): { override: string; effective: string; isDefault: boolean } {
  const [override, setOverride] = useState(current);
  useEffect(() => {
    const fn = () => setOverride(current);
    listeners.add(fn);
    void loadMcpConfig(); // 组件挂载时确保已加载（即使 App 启动未调）
    return () => { listeners.delete(fn); };
  }, []);
  return { override, effective: getMcpUrl(), isDefault: !override.trim() };
}
