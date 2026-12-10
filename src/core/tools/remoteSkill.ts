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
import { API_BASE, getApiKey, config } from '../../config';
import { t } from '../i18n';
import { withRetry } from '../utils/retry';
import { isMcpReady, listMcpResources, readMcpResource, onMcpResourcesChanged } from './mcpTool';

const REQUEST_TIMEOUT_MS = 6000;

export interface SkillSummary {
  name: string;
  description: string;
  /** MCP resource 的 uri（skill://<name>）；REST 来源时为空 */
  uri?: string;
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
  /** 最近一次清单来源：mcp / rest */
  source: string;
  /** 最近一次问题命中的 skill（debug 面板验证首轮命中、未走 read_skill 试探轮） */
  lastMatch: string;
}
/** 最近一次 skill 加载状态（供 debug 面板） */
export const remoteSkillDebug: RemoteSkillDebug = { count: 0, details: 0, error: '', loadedAt: 0, names: '', source: '', lastMatch: '' };

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`skill timeout: ${label}`)), ms);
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

/** skill name → MCP resource uri（MCP 来源时用于读正文） */
const skillUriCache = new Map<string, string>();
/** 正文缓存（skill 正文不常变，拉一次即缓存） */
const detailCache = new Map<string, string>();

// 服务端推 resources/list_changed：清 uri 映射与正文缓存，下次重新拉
onMcpResourcesChanged(() => {
  skillUriCache.clear();
  detailCache.clear();
});

/** 从 skill://<name> 提取 name（服务端未给 name 字段时兜底） */
function nameFromUri(uri: string): string {
  const m = /^skill:\/\/(.+)$/.exec(uri);
  return m ? m[1] : uri;
}

/**
 * 从 MCP resources 拉 skill 清单（服务端把 skill 以 skill://<name> 暴露）。
 * 只认 skill:// 前缀，避免 resources 里其它文本资源（文件、数据源）被当成 skill。
 */
async function fetchSkillListFromMcp(): Promise<SkillSummary[]> {
  const resources = await listMcpResources();
  return resources
    .filter(r => r.uri.startsWith('skill://'))
    .map(r => ({
      name: (r.name && r.name.trim()) || nameFromUri(r.uri),
      description: (r.description ?? '').trim(),
      uri: r.uri,
    }))
    .filter(s => !!s.name);
}

/** 拉清单：MCP resources 优先，空/未就绪/失败回退 REST /skills。 */
export async function fetchSkillList(
  baseUrl: string | undefined,
  apiKey?: string,
  retryCount = 2,
): Promise<SkillSummary[]> {
  // 1. MCP 通道（服务端已把 skill 暴露为 resource）
  if (isMcpReady()) {
    try {
      const skills = await fetchSkillListFromMcp();
      if (skills.length) {
        skillUriCache.clear();
        for (const s of skills) if (s.uri) skillUriCache.set(s.name, s.uri);
        remoteSkillDebug.count = skills.length;
        remoteSkillDebug.names = skills.map(s => s.name).join(',');
        remoteSkillDebug.loadedAt = Date.now();
        remoteSkillDebug.error = '';
        remoteSkillDebug.source = 'mcp';
        return skills;
      }
    } catch {
      // 落到 REST 回退
    }
  }

  // 2. REST 回退（迁移期兼容）
  const root = rootOf(baseUrl);
  if (!root) { remoteSkillDebug.error = t('debug.skillNoBaseUrl'); return []; }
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
    remoteSkillDebug.source = 'rest';
    return skills;
  } catch (e) {
    remoteSkillDebug.error = String((e as Error)?.message ?? e).slice(0, 80);
    return [];
  }
}

/** 设置页「技能」按钮：清缓存并重新拉清单，返回最新状态 */
export async function refreshSkillsNow(): Promise<{ count: number; source: string; error: string; names: string }> {
  skillUriCache.clear();
  detailCache.clear();
  const cfg = config.remoteSkills;
  await fetchSkillList(cfg?.baseUrl, cfg?.apiKey, cfg?.retryCount ?? 2);
  return {
    count: remoteSkillDebug.count,
    source: remoteSkillDebug.source,
    error: remoteSkillDebug.error,
    names: remoteSkillDebug.names,
  };
}

/** 拉单个 skill 正文：MCP resource 优先（有 uri 时），否则 REST /skills/{name}，带缓存 */
export async function fetchSkillDetail(
  name: string,
  baseUrl: string | undefined,
  apiKey?: string,
  retryCount = 2,
): Promise<string> {
  const cached = detailCache.get(name);
  if (cached !== undefined) return cached;

  // MCP 通道：清单来自 resources/list 时带 uri；缓存被通知清空时用约定格式兜底
  const uri = skillUriCache.get(name) ?? (isMcpReady() ? `skill://${name}` : '');
  if (uri && isMcpReady()) {
    try {
      const content = (await readMcpResource(uri)).trim();
      if (content) {
        detailCache.set(name, content);
        remoteSkillDebug.details++;
        return content;
      }
    } catch {
      // 落到 REST 回退
    }
  }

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

/**
 * 用 name + description 做意图匹配：统计 bigram 重合数，只保留得分最高的 skill（并列保留）。
 * 为什么不用「有 1 个重合就命中」：宽泛问法（如"用 askdata 查"）的 bigram 会同时和多个
 * skill 的 description 碰撞，把无关正文一起注入 prompt，反而干扰 LLM。按重合度取最优
 * 既保留漏命中捞回（name 参与），又避免多命中。闲聊不命中由 systemPrompt 兜底约束。
 */
export function matchSkillsByText(text: string, skills: SkillSummary[]): SkillSummary[] {
  const q = bigrams(text);
  if (!q.size) return [];
  const scored = skills.map(s => {
    const d = bigrams(`${s.name} ${s.description}`);
    let score = 0;
    for (const g of q) if (d.has(g)) score++;
    return { s, score };
  }).filter(x => x.score > 0);
  if (!scored.length) return [];
  const max = Math.max(...scored.map(x => x.score));
  return scored.filter(x => x.score === max).map(x => x.s);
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
export function skillsToManifest(skills: SkillSummary[], readHint?: string): string {
  if (!skills.length) return '';
  const lines = skills.map(s => `- ${s.name}: ${s.description}`);
  const hint = readHint?.trim();
  return [`${t('skill.manifestTitle')}${skillGuidePrefix}`, ...lines, ...(hint ? [hint] : [])].join('\n');
}

/** skillGuide 前缀：默认值取当前语言，RnAiHandler 每轮对话会再 setSkillGuidePrefix 覆盖 */
let skillGuidePrefix = t('ai.skillGuide');
export function setSkillGuidePrefix(prefix: string): void { if (prefix) skillGuidePrefix = prefix; }
