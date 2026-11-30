/**
 * Skill 路由：按意图把用户输入分派给自定义处理逻辑。
 * 无匹配时返回 undefined，由上层交给 LLM 自由生成。
 */

export interface Skill {
  name: string;
  description: string;
  /** 命中规则：关键词或正则 */
  match: (text: string) => boolean;
  run: (text: string, ctx: { callTool: (n: string, a: Record<string, unknown>) => Promise<unknown> }) => Promise<string> | string;
}

export class SkillRouter {
  private skills: Skill[] = [];

  register(skill: Skill): void { this.skills.push(skill); }

  async dispatch(
    text: string,
    ctx: { callTool: (n: string, a: Record<string, unknown>) => Promise<unknown> },
  ): Promise<string | undefined> {
    for (const skill of this.skills) {
      if (skill.match(text)) return skill.run(text, ctx);
    }
    return undefined;
  }
}
