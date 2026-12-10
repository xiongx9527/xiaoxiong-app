/**
 * 本地 skill 意图匹配：description 与 name 都参与 bigram 匹配，
 * 命中则直接注入 skill 正文，省掉 LLM 先 read_skill 再调工具的一轮往返。
 */
// remoteSkill 顶层导入 i18n → storage → AsyncStorage，jest 下需 mock
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(() => Promise.resolve(null)),
  setItem: jest.fn(() => Promise.resolve()),
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(() => Promise.resolve(null)),
  setItemAsync: jest.fn(() => Promise.resolve()),
  deleteItemAsync: jest.fn(() => Promise.resolve()),
}));

jest.mock('../src/config', () => ({
  API_BASE: 'https://api.test',
  config: { remoteSkills: { baseUrl: 'https://api.test', apiKey: '', retryCount: 2 } },
  getApiKey: () => '',
}));

import { matchSkillsByText } from '../src/core/tools/remoteSkill';

describe('matchSkillsByText', () => {
  const skills = [
    { name: 'askdata', description: '查询店铺经营数据与报表' },
    { name: 'haojia', description: '查找好价优惠商品' },
  ];

  test('description 命中：业务词重合', () => {
    expect(matchSkillsByText('推荐商品', skills).map(s => s.name)).toEqual(['haojia']);
  });

  test('name 命中：词只在 name 出现、不在 description', () => {
    // "帮我用 askdata 查一下" 里的 "ask" 与 name "askdata" 重合，但 description 无此词
    const matched = matchSkillsByText('用 askdata 查一下', skills);
    expect(matched.map(s => s.name)).toContain('askdata');
  });

  test('空问题返回空', () => {
    expect(matchSkillsByText('', skills)).toEqual([]);
  });
});
