/**
 * 报表图表的纯数据模型（移植自 app-product uni_app/src/features/report/chartModel.ts）。
 * 不 import 任何 UI，便于 node 环境单测。
 *
 * 契约：columns 列元数据 + rows 行数据分离；第一列作 x 分类轴，
 * 其余「全数值」列作 y 系列（支持多系列）。
 */

export interface ChartColumn {
  name: string;
  value: string;
}

export type ChartRow = Record<string, string | number>;
export type ChartType = 'column' | 'bar' | 'line';
export type SortDir = 'none' | 'desc' | 'asc';

export interface ChartAxes {
  /** x 轴（分类）列名 */
  xKey: string;
  /** y 轴（数值系列）列名，可多个 */
  yKeys: string[];
}

/** 单元格值是否为数字（含带千分位/小数/负数的字符串）。 */
export function isNumericValue(v: unknown): boolean {
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v === 'string') return v.trim() !== '' && /^-?\d[\d,]*\.?\d*$/.test(v.trim());
  return false;
}

/** 某列是否全为数值（空值跳过；无有效值不算数值列）。 */
export function isNumericColumn(rows: ChartRow[], key: string): boolean {
  const vals = rows.map((r) => r[key]).filter((v) => v !== '' && v != null);
  if (!vals.length) return false;
  return vals.every(isNumericValue);
}

/**
 * 从 columns + rows 推断 x/y 轴：
 * - 第一列恒作 x（分类轴），即使它也是数值（如序号/年份）；
 * - 其余列中「全数值」的作 y 系列；非数值列忽略（图表画不了）。
 */
export function inferAxes(columns: ChartColumn[], rows: ChartRow[]): ChartAxes | null {
  if (!columns.length || !rows.length) return null;
  const xKey = columns[0].value;
  const yKeys = columns.slice(1).map((c) => c.value).filter((key) => isNumericColumn(rows, key));
  if (!yKeys.length) return null;
  return { xKey, yKeys };
}

/**
 * 可用图表类型：chartType 为 column/bar/line 时提供这三种；
 * pie 不支持，回退为不提供（只显示明细表）。无数据一律不提供。
 */
export function chartTypesFor(
  columns: ChartColumn[],
  rows: ChartRow[],
  chartType?: string,
): ChartType[] {
  if (!inferAxes(columns, rows)) return [];
  if (chartType === 'column' || chartType === 'bar' || chartType === 'line') {
    return ['column', 'bar', 'line'];
  }
  return [];
}

/**
 * 数量轴刻度上限：把真实最大值向上取整洁刻度（4→5、39→40、123→150）。
 * 返回 { max, step }——max 是轴顶，step 是每格步长。
 */
export function niceScale(rawMax: number): { max: number; step: number } {
  if (!Number.isFinite(rawMax) || rawMax <= 0) return { max: 4, step: 1 };
  const target = (rawMax + 0.0001) / 4;
  let step = 1;
  while (step < target) {
    if (step * 5 <= target) step *= 10;
    else if (step * 2 <= target) step *= 5;
    else step *= 2;
  }
  if (step * 4 <= rawMax) step *= 2; // 轴顶恰好等于最大值时再升一档，留余量
  return { max: step * 4, step };
}

/** 取单元格数值（去千分位）；非数字返回 0。 */
function toNumber(v: string | number | undefined): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string') {
    const n = Number(v.replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

/** 三态排序：none 原序、desc 降序、asc 升序；不改原数组（返回新数组）。 */
export function sortRows(rows: ChartRow[], key: string, dir: SortDir): ChartRow[] {
  if (dir === 'none') return rows.slice();
  const numeric = isNumericColumn(rows, key);
  return rows.slice().sort((a, b) => {
    const va = a[key];
    const vb = b[key];
    if (va === '' || va == null) return 1;   // 空值恒排末尾
    if (vb === '' || vb == null) return -1;
    let cmp: number;
    if (numeric) cmp = toNumber(va) - toNumber(vb);
    else {
      try { cmp = new Intl.Collator('zh-CN').compare(String(va), String(vb)); }
      catch { cmp = String(va).localeCompare(String(vb)); }
    }
    return dir === 'asc' ? cmp : -cmp;
  });
}
