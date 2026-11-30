/**
 * 远程 Skill：参照现有 gateway 的 remoteSkills.ts 实现——渐进披露。
 *
 *   GET /skills              → { skills: [{ name, description }] }（仅启用项，摘要）
 *   GET /skills/{name}       → { name, description, content(markdown) }
 *
 * 规则不在 App 硬编码：Skill 正文由服务端（model-proxy:19529）维护，
 * 拉取后注入 LLM systemPrompt，让模型知道「遇到统计/报表等场景要调工具」。
 * 失败降级：任一环节失败只记日志、返回空列表，绝不影响其余能力；带重试与退避。
 */

import type { ToolRegistry } from '../ai/tools';

export interface RemoteSkill {
  name: string;
  description: string;
  content: string;
}

export interface RemoteSkillSource {
  /** 服务根地址（如 http://10.0.2.2:19529） */
  baseUrl: string;
  apiKey?: string;
  retryCount?: number;
  refreshMs?: number;
  debug?: boolean;
}

let timer: ReturnType<typeof setInterval> | null = null;

async function getJson(url: string, apiKey?: string): Promise<unknown> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

/** 单次拉取（含逐条详情，单条失败不影响整体） */
async function fetchOnce(src: RemoteSkillSource): Promise<RemoteSkill[]> {
  const root = (src.baseUrl || '').trim().replace(/\/+$/, '');
  if (!root) return [];
  const list = await getJson(`${root}/skills`, src.apiKey) as {
    skills?: Array<{ name?: string; description?: string }>;
  };
  const items = (list?.skills ?? []).filter(
    (s): s is { name: string; description: string } => typeof s?.name === 'string' && !!s.name,
  );
  const skills: RemoteSkill[] = [];
  for (const s of items) {
    try {
      const detail = await getJson(`${root}/skills/${encodeURIComponent(s.name)}`, src.apiKey) as {
        name?: string; description?: string; content?: string;
      };
      skills.push({
        name: detail?.name ?? s.name,
        description: (detail?.description ?? s.description ?? '').trim(),
        content: (detail?.content ?? '').trim(),
      });
    } catch {
      // 单条详情失败跳过，不影响其它 Skill（与现有 gateway 一致）
    }
  }
  return skills;
}

/** 带重试 + 指数退避的拉取，失败返回空列表 */
export async function fetchRemoteSkills(src: RemoteSkillSource): Promise<RemoteSkill[]> {
  const retries = Math.max(0, Math.min(10, src.retryCount ?? 2));
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fetchOnce(src);
    } catch (e) {
      lastErr = e as Error;
      if (src.debug) console.warn(`[remote skills] 第 ${attempt + 1} 次失败:`, lastErr.message);
      if (attempt < retries) {
        await new Promise(r => setTimeout(r, Math.min(5000, 500 * Math.pow(2, attempt))));
      }
    }
  }
  if (src.debug) console.warn('[remote skills] 全部失败:', lastErr?.message);
  return [];
}

/** 把 Skill 列表拼成 systemPrompt 追加片段（清单常驻 + 正文按指引注入） */
export function skillsToPromptAddon(skills: RemoteSkill[]): string {
  if (!skills.length) return '';
  const blocks = skills.map(s =>
    `### Skill: ${s.name}\n${s.description ? `${s.description}\n` : ''}${s.content}`.trim(),
  );
  return [
    '【可用技能指引·来自服务端动态配置】下面是本助手可用的技能操作指引，遇到对应场景时严格按指引调用工具，不要凭记忆或历史直接回答。',
    ...blocks,
  ].join('\n');
}

/** 当前已加载的远程 Skill（供 prompt 注入） */
let loaded: RemoteSkill[] = [];
export function getRemoteSkills(): RemoteSkill[] { return loaded; }

/** 启动加载并可选定时刷新；返回加载数量 */
export async function loadRemoteSkills(src: RemoteSkillSource): Promise<number> {
  loaded = await fetchRemoteSkills(src);
  if (src.refreshMs && src.refreshMs > 0 && !timer) {
    timer = setInterval(() => { void fetchRemoteSkills(src).then(s => { loaded = s; }); }, src.refreshMs);
  }
  return loaded.length;
}

export function stopRemoteSkillRefresh(): void {
  if (timer) { clearInterval(timer); timer = null; }
}
