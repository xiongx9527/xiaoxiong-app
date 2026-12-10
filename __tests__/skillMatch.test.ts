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

  test('宽泛问法多命中时只取重合度最高的那个', () => {
    // 线上 4 个 skill："用 askdata 查" 的 bigram 会和多个 description 碰撞，
    // 但 askdata 自身 name+desc 重合最多 → 应只返回它，不把 weather/amap 正文一起注入。
    const online = [
      { name: 'askdata-query', description: '统计/报表/数量/成绩/多少/几个/班/单/卖了/销售额/订单/各年级等数据查询：调用 askdata MCP 工具查真实数据，结果由报表展示区渲染' },
      { name: 'weather-query', description: '天气查询：用户问天气/气温/冷不冷/下不下雨/未来天气时，按城市名先调 geocode 拿经纬度再调 weather' },
      { name: 'amap-search', description: '地图地点搜索：找地点/查地址/搜附近店铺/按区域找POI时，按输入选 amap_around / amap_text / amap_polygon' },
    ];
    expect(matchSkillsByText('用 askdata 查', online).map(s => s.name)).toEqual(['askdata-query']);
  });

  test('空问题返回空', () => {
    expect(matchSkillsByText('', skills)).toEqual([]);
  });
});
