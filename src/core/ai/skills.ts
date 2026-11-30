/**
 * Skill 路由：按意图把用户输入分派给自定义处理逻辑。
 * 本地 Skill 与远程 Skill 统一注册；无匹配时返回 undefined，交给 LLM 自由生成。
 *
 * 命名约定：
 * - 本地 Skill：原名（如 weather）
 * - 远程 Skill：remote__ 前缀（由 loadRemoteSkills 自动加）
 */

export type SkillSource = 'local' | 'remote';

export interface Skill {
  name: string;
  description: string;
  match: (text: string) => boolean;
  run: (
    text: string,
    ctx: { callTool: (n: string, a: Record<string, unknown>) => Promise<unknown> },
  ) => Promise<string> | string;
  source?: SkillSource;
}

export interface SkillInfo {
  name: string;
  description: string;
  source: SkillSource;
}

export const REMOTE_SKILL_PREFIX = 'remote__';

export class SkillRouter {
  private skills: Skill[] = [];

  register(skill: Skill): void {
    this.skills.push({ source: 'local', ...skill });
  }

  /** 远程 Skill 用带前缀的名字注册，避免与本地重名冲突 */
  registerRemote(skill: Skill): void {
    this.register({ ...skill, name: `${REMOTE_SKILL_PREFIX}${skill.name}`, source: 'remote' });
  }

  async dispatch(
    text: string,
    ctx: { callTool: (n: string, a: Record<string, unknown>) => Promise<unknown> },
  ): Promise<string | undefined> {
    for (const skill of this.skills) {
      if (skill.match(text)) return skill.run(text, ctx);
    }
    return undefined;
  }

  list(): SkillInfo[] {
    return this.skills.map(s => ({
      name: s.name, description: s.description, source: s.source ?? 'local',
    }));
  }
}
