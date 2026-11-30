/**
 * 内置 Skill（本地）：定位、时间。关键词命中后直接调工具，不经过 LLM。
 * 描述/关键词全部走 i18n，不硬编码。
 */

import type { SkillRouter } from '../ai/skills';
import { t } from '../i18n';
import { LOCATION_TOOL_NAME, TIME_TOOL_NAME } from '../tools/builtinTools';

/** 关键词按语言返回，避免把中文写死在逻辑里 */
function keywords(key: 'skill.locMatch' | 'skill.timeMatch'): RegExp {
  return new RegExp(t(key), 'i');
}

export function registerBuiltinSkills(skills: SkillRouter): void {
  skills.register({
    name: 'location',
    description: t('skill.location'),
    match: (text) => keywords('skill.locMatch').test(text),
    run: async (_text, { callTool }) => String(await callTool(LOCATION_TOOL_NAME, {})),
  });

  skills.register({
    name: 'time',
    description: t('skill.time'),
    match: (text) => keywords('skill.timeMatch').test(text),
    run: async (_text, { callTool }) => String(await callTool(TIME_TOOL_NAME, {})),
  });
}
