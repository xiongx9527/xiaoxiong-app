/**
 * read_skill 工具：本地意图匹配未命中时，LLM 自行读 skill 正文的兜底通道。
 */
// i18n → storage → AsyncStorage 在 jest 下需要 mock（RN preset 未提供原生模块）
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(() => Promise.resolve(null)),
  setItem: jest.fn(() => Promise.resolve()),
}));

jest.mock('../src/config', () => ({
  config: { remoteSkills: { baseUrl: 'https://api.test', apiKey: '', retryCount: 2 } },
}));

jest.mock('../src/core/tools/remoteSkill', () => ({
  fetchSkillDetail: jest.fn(),
  fetchSkillList: jest.fn(),
}));

import { createReadSkillTool, READ_SKILL_TOOL_NAME } from '../src/core/tools/skillTool';
import { fetchSkillDetail, fetchSkillList } from '../src/core/tools/remoteSkill';
import { config } from '../src/config';

const mockDetail = fetchSkillDetail as jest.Mock;
const mockList = fetchSkillList as jest.Mock;

type Call = (args: { name?: string }) => Promise<string>;

describe('read_skill tool', () => {
  beforeEach(() => {
    mockDetail.mockReset();
    mockList.mockReset();
  });

  test('returns skill markdown content when found', async () => {
    mockDetail.mockResolvedValue('# 问数指引\n先调用 askdata 工具。');
    const tool = createReadSkillTool();

    const result = await (tool.call as unknown as Call)({ name: 'askdata-query' });

    expect(tool.name).toBe(READ_SKILL_TOOL_NAME);
    expect(mockDetail).toHaveBeenCalledWith('askdata-query', 'https://api.test', '', 2);
    expect(result).toContain('askdata');
  });

  test('missing skill returns available names for retry', async () => {
    mockDetail.mockResolvedValue('');
    mockList.mockResolvedValue([
      { name: 'askdata-query', description: '问数' },
      { name: 'weather-query', description: '天气' },
    ]);
    const tool = createReadSkillTool();

    const result = await (tool.call as unknown as Call)({ name: 'nope' });

    expect(result).toContain('askdata-query');
    expect(result).toContain('weather-query');
  });

  test('without skill config the tool does not hit the network', async () => {
    const saved = config.remoteSkills;
    (config as { remoteSkills?: unknown }).remoteSkills = undefined;
    const tool = createReadSkillTool();

    const result = await (tool.call as unknown as Call)({ name: 'askdata-query' });

    expect(mockDetail).not.toHaveBeenCalled();
    expect(mockList).not.toHaveBeenCalled();
    expect(typeof result).toBe('string');
    (config as { remoteSkills?: unknown }).remoteSkills = saved;
  });
});
