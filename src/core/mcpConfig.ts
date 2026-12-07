/**
 * MCP 端点配置（设置页可配 + 持久化 + 响应式）：
 * - mcpUrl 为空字符串 = 使用 app.config.json 的默认值（即「使用默认」）
 * - 非空 = 覆盖地址（可包含实例 slug，如 https://host/mcp/default/）
 *
 * 改完后需让 MCP 会话重连才生效（见 reconnectMcp），下一轮对话自动用新地址。
 */
import { useEffect, useState } from 'react';
import { storage } from './storage';
import { config } from '../config';

const K_MCP_URL = 'app.mcpUrl';

type Listener = () => void;
const listeners = new Set<Listener>();
function notify(): void { listeners.forEach(l => l()); }

/** 默认地址（app.config.json / 注入） */
export function getDefaultMcpUrl(): string {
  return config.mcp?.url ?? '';
}
/** 当前生效地址：覆盖值优先，空则用默认 */
export function getMcpUrl(): string {
  return current.trim() || getDefaultMcpUrl();
}
/** 原始覆盖值（空=使用默认） */
export function getMcpUrlOverride(): string { return current; }

/** 实例信息（GET /mcp/instances 返回） */
export interface McpInstance {
  slug: string;
  name: string;
  description?: string;
}
/** 从当前 MCP 地址推导服务根，拉取可用实例列表。失败时返回空数组（不抛错）。 */
export async function fetchMcpInstances(timeoutMs = 8000): Promise<McpInstance[]> {
  try {
    const u = new URL(getMcpUrl());
    // /mcp/ 或 /mcp/{slug}/ → 服务根
    const idx = u.pathname.indexOf('/mcp/');
    const base = idx >= 0 ? u.origin + u.pathname.slice(0, idx) : u.origin;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${base}/mcp/instances`, { signal: ctrl.signal });
      if (!res.ok) return [];
      const data = await res.json() as { instances?: McpInstance[] };
      return Array.isArray(data.instances) ? data.instances : [];
    } finally {
      clearTimeout(timer);
    }
  } catch { return []; }
}
/** 用实例 slug 拼完整 MCP 端点：https://host/mcp/{slug}/ */
export function buildMcpUrlForInstance(slug: string): string {
  const u = new URL(getMcpUrl());
  const idx = u.pathname.indexOf('/mcp/');
  const base = idx >= 0 ? u.origin + u.pathname.slice(0, idx) : u.origin;
  const clean = slug.trim();
  return `${base}/mcp/${clean}/`;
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
  return { override, effective: override.trim() || getDefaultMcpUrl(), isDefault: !override.trim() };
}
