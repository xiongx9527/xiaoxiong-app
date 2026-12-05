/**
 * 远程 Skill 加载（渐进披露，遵循服务端接口设计）：
 *   GET /skills        → 清单（仅 name + description，轻量，常驻 systemPrompt）
 *   GET /skills/{name} → 正文（markdown，按需拉取并缓存）
 *
 * 之前把全部正文一次性塞进 systemPrompt（2.4k 字/1.6k token），绝大多数对话用不到。
 * 现在清单常驻、正文按需：本地用 description 做意图匹配，命中才调正文接口。
 *
 * 失败降级：任一环节失败只记 debug、返回空，绝不影响助手其余能力；按 retryCount 重试。
 */
import { API_BASE, getApiKey } from '../../config';
import { withRetry } from '../utils/retry';

const REQUEST_TIMEOUT_MS = 6000;

export interface SkillSummary {
  name: string;
  description: string;
}
export interface RemoteSkill extends SkillSummary {
  content: string;
}

export interface RemoteSkillDebug {
  count: number;
  details: number;
  error: string;
  loadedAt: number;
  names: string;
}
/** 最近一次 skill 加载状态（供 debug 面板） */
export const remoteSkillDebug: RemoteSkillDebug = { count: 0, details: 0, error: '', loadedAt: 0, names: '' };

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`skill 超时：${label}`)), ms);
    p.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
}

/** 单次请求（带超时），失败抛错 */
async function getJson(url: string, apiKey?: string): Promise<unknown> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await withTimeout(fetch(url, { headers }), REQUEST_TIMEOUT_MS, url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function rootOf(baseUrl?: string): string {
  return (baseUrl || API_BASE || '').trim().replace(/\/+$/, '');
}

/** 清单缓存（refreshMs 内复用） */
let listCache: { skills: SkillSummary[]; at: number } | null = null;
/** 正文缓存（skill 正文不常变，拉一次即缓存） */
const detailCache = new Map<string, string>();

/** 拉清单：GET /skills → { skills: [{name, description}] } */
export async function fetchSkillList(
  baseUrl: string | undefined,
  apiKey?: string,
  retryCount = 2,
): Promise<SkillSummary[]> {
  const root = rootOf(baseUrl);
  if (!root) { remoteSkillDebug.error = '未配置服务地址'; return []; }
  const key = getApiKey(apiKey);
  const retries = Number.isInteger(retryCount) && retryCount >= 0 && retryCount <= 10 ? retryCount : 2;
  try {
    const skills = await withRetry(async () => {
      const list = await getJson(`${root}/skills`, key) as { skills?: Array<{ name?: string; description?: string }> };
      return (list?.skills ?? []).filter(
        (s): s is { name: string; description: string } => typeof s?.name === 'string' && !!s.name,
      ).map(s => ({ name: s.name, description: (s.description ?? '').trim() }));
    }, { retries });
    remoteSkillDebug.count = skills.length;
    remoteSkillDebug.names = skills.map(s => s.name).join(',');
    remoteSkillDebug.loadedAt = Date.now();
    remoteSkillDebug.error = '';
    return skills;
  } catch (e) {
    remoteSkillDebug.error = String((e as Error)?.message ?? e).slice(0, 80);
    return [];
  }
}

/** 拉单个 skill 正文：GET /skills/{name} → { content }，带缓存 */
export async function fetchSkillDetail(
  name: string,
  baseUrl: string | undefined,
  apiKey?: string,
  retryCount = 2,
): Promise<string> {
  const cached = detailCache.get(name);
  if (cached !== undefined) return cached;
  const root = rootOf(baseUrl);
  if (!root) return '';
  const key = getApiKey(apiKey);
  const retries = Number.isInteger(retryCount) && retryCount >= 0 && retryCount <= 10 ? retryCount : 2;
  try {
    const content = await withRetry(async () => {
      const detail = await getJson(`${root}/skills/${encodeURIComponent(name)}`, key) as { content?: string };
      return (detail?.content ?? '').trim();
    }, { retries });
    if (content) {
      detailCache.set(name, content);
      remoteSkillDebug.details++;
    }
    return content;
  } catch {
    return '';
  }
}

/** 汉字 bigram：用于轻量意图匹配（不写死关键词，自动从服务端 description 学习） */
function bigrams(s: string): Set<string> {
  const clean = s.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').toLowerCase();
  const set = new Set<string>();
  for (let i = 0; i < clean.length - 1; i++) set.add(clean.slice(i, i + 2));
  return set;
}

/** 用 description 做意图匹配：用户问题与哪个 skill 的场景描述有重合 bigram 就加载谁 */
export function matchSkillsByText(text: string, skills: SkillSummary[]): SkillSummary[] {
  const q = bigrams(text);
  if (!q.size) return [];
  return skills.filter(s => {
    const d = bigrams(s.description);
    for (const g of q) if (d.has(g)) return true;
    return false;
  });
}

/** 把命中的 skill（清单 + 正文）拼成 systemPrompt 片段 */
export function skillsToPromptAddon(skills: RemoteSkill[]): string {
  if (!skills.length) return '';
  const blocks = skills.map(s =>
    `### Skill: ${s.name}\n${s.description ? `${s.description}\n` : ''}${s.content}`.trim(),
  );
  return [skillGuidePrefix, ...blocks].join('\n');
}

/** 只放清单（name + description），不放正文——常驻 systemPrompt，100 字级别 */
export function skillsToManifest(skills: SkillSummary[]): string {
  if (!skills.length) return '';
  const lines = skills.map(s => `- ${s.name}: ${s.description}`);
  return [`【可用技能】${skillGuidePrefix}`, ...lines].join('\n');
}

/** i18n 的 skillGuide 前缀（中文兜底，英文环境用传入值覆盖） */
let skillGuidePrefix = '【可用技能指引·来自服务端动态配置】遇到对应场景时严格按指引调用工具，不要凭记忆或历史直接回答。';
export function setSkillGuidePrefix(prefix: string): void { if (prefix) skillGuidePrefix = prefix; }
