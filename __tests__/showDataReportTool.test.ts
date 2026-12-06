/**
 * show_data_report 系统工具：payload 解析、blocks/扁平入参、chart/table/image 分派、错误格式。
 */
// i18n → storage → AsyncStorage 在 jest 下需 mock（RN preset 未提供原生模块）
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(() => Promise.resolve(null)),
  setItem: jest.fn(() => Promise.resolve()),
}));

import { createShowDataReportTool, setDataReportEmitter, type DataReportPayload } from '../src/core/tools/dataReportTool';

describe('show_data_report tool', () => {
  let emitted: DataReportPayload[] = [];
  beforeEach(() => { emitted = []; setDataReportEmitter(p => emitted.push(p)); });

  it('扁平 columns/rows + chartType → chart 块', async () => {
    const tool = createShowDataReportTool();
    await tool.call({ payload: JSON.stringify({
      title: '各年级班级数',
      columns: [{ name: '年级', value: 'grade' }, { name: '班级数', value: 'count' }],
      rows: [{ grade: '一年级', count: 4 }, { grade: '二年级', count: 5 }],
      chartType: 'column',
    }) });
    expect(emitted).toHaveLength(1);
    expect(emitted[0].title).toBe('各年级班级数');
    expect(emitted[0].blocks[0].type).toBe('chart');
    const b = emitted[0].blocks[0] as Extract<DataReportPayload['blocks'][0], { type: 'chart' }>;
    expect(b.chartType).toBe('column');
    expect(b.rows).toHaveLength(2);
  });

  it('对象入参 + blocks[] 多块（chart + image）', async () => {
    const tool = createShowDataReportTool();
    await tool.call({ payload: {
      blocks: [
        { type: 'table', columns: [{ name: 'A', value: 'a' }], rows: [{ a: 'x' }] },
        { type: 'image', url: 'https://example.com/chart.png', title: '图' },
      ],
    } });
    expect(emitted[0].blocks.map(b => b.type)).toEqual(['table', 'image']);
  });

  it('pie / 无数值 y 列 → 回退 table 块', async () => {
    const tool = createShowDataReportTool();
    await tool.call({ payload: {
      columns: [{ name: '姓名', value: 'name' }, { name: '城市', value: 'city' }],
      rows: [{ name: '张三', city: '北京' }],
      chartType: 'pie',
    } });
    expect(emitted[0].blocks[0].type).toBe('table');
  });

  it('imageUrl 非 http(s) 被忽略', async () => {
    const tool = createShowDataReportTool();
    await tool.call({ payload: { imageUrl: 'javascript:alert(1)' } });
    expect(emitted).toHaveLength(0);
  });

  it('空数据 / 非法格式不 emit', async () => {
    const tool = createShowDataReportTool();
    expect(await tool.call({ payload: 'not json' })).toContain('格式');
    expect(await tool.call({ payload: { columns: [], rows: [] } })).toContain('格式');
    expect(emitted).toHaveLength(0);
  });

  it('followUps 追问列表（字符串/对象）+ followUpsTitle 标题', async () => {
    const tool = createShowDataReportTool();
    await tool.call({ payload: {
      columns: [{ name: '年级', value: 'grade' }, { name: '班级数', value: 'count' }],
      rows: [{ grade: '一年级', count: 4 }],
      followUps: ['一年级有几个班？', { title: '二年级呢？' }],
      followUpsTitle: '换个问法',
    } });
    expect(emitted[0].followUps).toEqual(['一年级有几个班？', '二年级呢？']);
    expect(emitted[0].followUpsTitle).toBe('换个问法');
  });

  it('合法数据 emit 并返回展示条数', async () => {
    const tool = createShowDataReportTool();
    const ret = await tool.call({ payload: {
      columns: [{ name: 'A', value: 'a' }, { name: 'B', value: 'b' }],
      rows: [{ a: 'x', b: 3 }],
    } });
    expect(ret).toContain('1');
    expect(emitted).toHaveLength(1);
  });
});
