/**
 * 本地 read_skill 工具：skill 清单常驻 systemPrompt，LLM 自行判断需要哪份正文时主动调用。
 *
 * 为什么需要：本地 matchSkillsByText 靠 description 的 bigram 匹配，「上个月有多少订单」
 * 这类业务词不在 description 里就漏命中；此时至少还有清单，LLM 可以自己读正文兜底。
 * 本地匹配命中时仍直接注入正文（省一轮工具调用），未命中才走这里。
 */
import { z } from 'zod';
import { config } from '../../config';
import { t } from '../i18n';
import { fetchSkillDetail, fetchSkillList } from './remoteSkill';

export const READ_SKILL_TOOL_NAME = 'read_skill';

export function createReadSkillTool() {
  return {
    name: READ_SKILL_TOOL_NAME,
    description: t('tool.readSkill'),
    inputSchema: z.object({
      name: z.string().describe(t('tool.readSkillParam')),
    }),
    call: async (args: { name?: string }): Promise<string> => {
      const name = (args?.name ?? '').trim();
      const cfg = config.remoteSkills;
      const content = name && cfg
        ? await fetchSkillDetail(name, cfg.baseUrl, cfg.apiKey, cfg.retryCount ?? 2)
        : '';
      if (content) return content;

      // 未找到：把可用清单回给 LLM，让它换个名字重试或直接回答
      const list = cfg ? await fetchSkillList(cfg.baseUrl, cfg.apiKey, cfg.retryCount ?? 2) : [];
      const names = list.map(s => s.name).join(', ');
      return names
        ? t('tool.readSkillMissing', { name, names })
        : t('tool.readSkillEmpty', { name });
    },
  };
}
