/**
 * Skill 路由（Node.js 网关侧，本地 Skill）。
 * 远程 Skill 由 RN 侧经 sysPrompt 注入（见 RN 侧 skills/remote.ts），不在这里。
 * 命中关键词后直接处理，不经过 LLM。
 */

'use strict';

function createSkills(tools) {
  return [
    {
      name: 'time',
      description: '查询当前时间',
      match: (t) => /几点|现在.*时间|今天.*号|星期几|what time|current time/i.test(t),
      run: async (_t, id) => String(await tools.callTool('get_time', {}, id)),
    },
    {
      name: 'weather',
      description: '查询天气（经 RN 工具桥接）',
      match: (t) => /天气|气温|weather/i.test(t),
      run: async (t, id) => {
        const r = await tools.callTool('mcp__get_weather', { text: t }, id);
        return typeof r === 'string' ? r : JSON.stringify(r);
      },
    },
  ];
}

module.exports = { createSkills };
