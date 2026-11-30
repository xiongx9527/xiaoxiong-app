/**
 * 内置 Skill（本地）：定位、时间。关键词命中后直接调用内置工具，不经过 LLM。
 * 参照现有 gateway 的 skill 模式（music_skill / auspicious_skill 等）。
 */

import type { SkillRouter } from '../ai/skills';
import { LOCATION_TOOL_NAME, TIME_TOOL_NAME } from '../tools/builtinTools';

export function registerBuiltinSkills(skills: SkillRouter): void {
  skills.register({
    name: 'location',
    description: '查询当前位置',
    match: (text) => /我在哪|哪儿|哪里|附近|位置|定位|address|where|nearby/i.test(text),
    run: async (_text, { callTool }) =>
      String(await callTool(LOCATION_TOOL_NAME, {})),
  });

  skills.register({
    name: 'time',
    description: '查询当前时间',
    match: (text) => /几点|现在.*时间|今天.*号|星期几|几点了|what time|current time|weekday/i.test(text),
    run: async (_text, { callTool }) =>
      String(await callTool(TIME_TOOL_NAME, {})),
  });
}
