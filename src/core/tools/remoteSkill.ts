/**
 * 远程 Skill 加载（参照 app-product gateway 的 remoteSkills.ts）。
 *
 * 服务端（model-proxy）提供渐进披露接口：
 *   GET /skills        → { skills: [{name, description}] }
 *   GET /skills/{name} → { name, description, content(markdown) }
 *
 * 规则不在 App 硬编码：skill 正文由服务端维护，拉取后注入 systemPrompt，
 * 让 LLM 知道「遇到购物/问数等场景要调工具」等指引。
 *
 * 失败降级：任一环节失败只记 debug、返回空列表，绝不影响助手其余能力；按 retryCount 重试。
 */
import { API_BASE, getApiKey } from '../../config';
import { withRetry } from '../utils/retry';

const REQUEST_TIMEOUT_MS = 6000;

export interface RemoteSkill {
  name: string;
  description: string;
  content: string;
}

export interface RemoteSkillDebug {
  count: number;
  error: string;
  loadedAt: number;
  names: string;
}
/** 最近一次 skill 加载状态（供 debug 面板） */
export const remoteSkillDebug: RemoteSkillDebug = { count: 0, error: '', loadedAt: 0, names: '' };

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`skill 超时：${label}`)), ms);
    p.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
}

/** 单次请求（带超时），失败抛错。 */
async function getJson(url: string, apiKey?: string): Promise<unknown> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await withTimeout(fetch(url, { headers }), REQUEST_TIMEOUT_MS, url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * 拉取 skill 清单 + 正文。baseUrl 省略则走 API_BASE（与语音同源）。
 * retryCount=0 不重试；失败退避 500ms×2^n（上限 5s）。
 */
export async function fetchRemoteSkills(
  baseUrl: string | undefined,
  apiKey?: string,
  retryCount = 2,
): Promise<RemoteSkill[]> {
  const root = (baseUrl || API_BASE || '').trim().replace(/\/+$/, '');
  if (!root) { remoteSkillDebug.error = '未配置服务地址'; return []; }
  const key = getApiKey(apiKey); // 通用 key 优先，未注入时回退到调用方传入
  const retries = Number.isInteger(retryCount) && retryCount >= 0 && retryCount <= 10 ? retryCount : 2;

  try {
    const skills = await withRetry(async () => {
      const list = await getJson(`${root}/skills`, key) as { skills?: Array<{ name?: string; description?: string }> };
      const items = (list?.skills ?? []).filter(
        (s): s is { name: string; description: string } => typeof s?.name === 'string' && !!s.name,
      );
      const result: RemoteSkill[] = [];
      for (const s of items) {
        try {
          const detail = await getJson(`${root}/skills/${encodeURIComponent(s.name)}`, key) as {
            name?: string; description?: string; content?: string;
          };
          result.push({
            name: detail?.name ?? s.name,
            description: (detail?.description ?? s.description ?? '').trim(),
            content: (detail?.content ?? '').trim(),
          });
        } catch {
          // 单条详情失败不影响其余 skill
        }
      }
      return result;
    }, { retries });

    remoteSkillDebug.count = skills.length;
    remoteSkillDebug.names = skills.map(s => s.name).join(',');
    remoteSkillDebug.loadedAt = Date.now();
    remoteSkillDebug.error = '';
    return skills;
  } catch (e) {
    // 失败静默降级：绝不影响助手其余能力
    remoteSkillDebug.error = String((e as Error)?.message ?? e).slice(0, 80);
    return [];
  }
}

/**
 * 把 skill 拼成 systemPrompt 追加片段：清单（name+description）+ 各 skill 正文。
 * 用明确分隔与「以下是操作指引」前缀，避免 LLM 把 skill 正文当用户指令。
 */
export function skillsToPromptAddon(skills: RemoteSkill[]): string {
  if (!skills.length) return '';
  const blocks = skills.map(s =>
    `### Skill: ${s.name}\n${s.description ? `${s.description}\n` : ''}${s.content}`.trim(),
  );
  return [skillGuidePrefix, ...blocks].join('\n');
}

/** i18n 的 skillGuide 前缀（中文兜底，英文环境用传入值覆盖） */
let skillGuidePrefix = '【可用技能指引·来自服务端动态配置】下面是本助手可用的技能操作指引，遇到对应场景时严格按指引调用工具，不要凭记忆或历史直接回答。';
export function setSkillGuidePrefix(prefix: string): void { if (prefix) skillGuidePrefix = prefix; }
