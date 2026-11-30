/**
 * Skill 路由（网关侧）：数据驱动，本地 + 远程 Skill，不硬编码具体工具名。
 * 远程 Skill 由 RN 注入（app.skills），命中后经闭包 toolService 调用工具。
 * 描述/关键词全部走 i18n。
 */

'use strict';

const { t } = require('../../i18n');

function createSkillRouter(toolService) {
  let skills = [];

  function registerLocal(list) {
    skills = skills.filter(s => s.source !== 'local').concat(
      list.map(s => ({ ...s, source: 'local' })),
    );
  }

  function registerRemote(list) {
    const remote = (list ?? []).map(s => ({
      name: `remote__${s.name}`,
      description: s.description ?? s.name,
      source: 'remote',
      match: (text) => (s.keywords ?? []).some(k => String(text).includes(k)),
      run: async (text) => {
        const args = s.passthroughText === false ? {} : { text };
        const r = await toolService.callTool(s.tool, args);
        return typeof r === 'string' ? r : JSON.stringify(r);
      },
    }));
    skills = skills.filter(s => s.source !== 'remote').concat(remote);
  }

  async function dispatch(text) {
    for (const skill of skills) {
      if (!skill.match(text)) continue;
      const reply = await skill.run(text);
      if (reply) return reply;
    }
    return null;
  }

  return { registerLocal, registerRemote, dispatch, list: () => skills.map(s => ({ name: s.name, description: s.description, source: s.source })) };
}

/** 默认本地 Skill（闭包持有 toolService） */
function defaultLocalSkills(toolService) {
  return [{
    name: 'time',
    description: t('skill.time'),
    match: (text) => new RegExp(t('skill.timeMatch'), 'i').test(text),
    run: async () => String(await toolService.callTool('get_time', {})),
  }];
}

module.exports = { createSkillRouter, defaultLocalSkills };
