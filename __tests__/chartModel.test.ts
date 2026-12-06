import { inferAxes, isNumericColumn, chartTypesFor, niceScale, sortRows } from '../src/core/report/chartModel';

describe('chartModel', () => {
  const columns = [
    { name: '年级', value: 'grade' },
    { name: '班级数', value: 'count' },
    { name: '备注', value: 'note' },
  ];
  const rows = [
    { grade: '一年级', count: 4, note: 'a' },
    { grade: '二年级', count: 12, note: 'b' },
  ];

  it('isNumericColumn: 全数值列 true，含文字列 false', () => {
    expect(isNumericColumn(rows, 'count')).toBe(true);
    expect(isNumericColumn(rows, 'grade')).toBe(false);
  });

  it('inferAxes: 第一列 x，数值列 y', () => {
    expect(inferAxes(columns, rows)).toEqual({ xKey: 'grade', yKeys: ['count'] });
    expect(inferAxes([], rows)).toBeNull();
    expect(inferAxes(columns, [])).toBeNull();
  });

  it('chartTypesFor: column/bar/line 可用，pie 回退空', () => {
    expect(chartTypesFor(columns, rows, 'column')).toEqual(['column', 'bar', 'line']);
    expect(chartTypesFor(columns, rows, 'pie')).toEqual([]);
  });

  it('niceScale: 向上取整洁刻度', () => {
    expect(niceScale(4).max).toBeGreaterThanOrEqual(4);
    expect(niceScale(12).max).toBeGreaterThanOrEqual(12);
    expect(niceScale(0).max).toBe(4);
  });

  it('sortRows: 三态排序不改原数组', () => {
    const asc = sortRows(rows, 'count', 'asc');
    expect(asc.map(r => r.count)).toEqual([4, 12]);
    expect(rows[0].count).toBe(4); // 原数组未变
    expect(sortRows(rows, 'count', 'desc').map(r => r.count)).toEqual([12, 4]);
    expect(sortRows(rows, 'count', 'none')).toEqual(rows);
  });
});
