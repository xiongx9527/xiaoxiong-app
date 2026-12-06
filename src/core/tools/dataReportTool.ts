/**
 * 系统工具 show_data_report：skill 驱动，LLM 把问数结果（columns/rows/chartType）
 * 原样传入，客户端解析出 ReportBlock[] 并 emit dataReport 事件，
 * App 在光球下方渲染报表（表格 / 柱状 / 条形 / 折线 / 图片）。
 */
import { z } from 'zod';
import { t } from '../i18n';
import type { DataReportPayload, ReportBlock, ReportColumn, ReportRow, DataReportChartType } from '../voice/types';
export type { DataReportPayload } from '../voice/types';

const HTTP_URL = /^https?:\/\//i;
const CHART_TYPES: DataReportChartType[] = ['column', 'bar', 'line'];

let emitter: ((p: DataReportPayload) => void) | null = null;
export function setDataReportEmitter(cb: (p: DataReportPayload) => void): void { emitter = cb; }

/** 解析列：{name, value}，value 必填 */
function parseColumns(raw: unknown): ReportColumn[] {
  if (!Array.isArray(raw)) return [];
  const out: ReportColumn[] = [];
  for (const c of raw) {
    if (!c || typeof c !== 'object') continue;
    const r = c as Record<string, unknown>;
    if (typeof r.value !== 'string' || !r.value) continue;
    out.push({ name: typeof r.name === 'string' && r.name ? r.name : r.value, value: r.value });
  }
  return out;
}

/** 解析行：只保留 string|number，null/undefined → '' */
function parseRows(raw: unknown): ReportRow[] {
  if (!Array.isArray(raw)) return [];
  const out: ReportRow[] = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const parsed: ReportRow = {};
    for (const [k, v] of Object.entries(r)) {
      if (typeof v === 'string' || typeof v === 'number') parsed[k] = v;
      else if (v == null) parsed[k] = '';
    }
    out.push(parsed);
  }
  return out;
}

/** 某列是否全为数值（空值跳过） */
function numericColumn(rows: ReportRow[], key: string): boolean {
  const vals = rows.map(r => r[key]).filter(v => v !== '' && v != null);
  if (!vals.length) return false;
  return vals.every(v => typeof v === 'number'
    ? Number.isFinite(v)
    : v.trim() !== '' && /^-?\d[\d,]*\.?\d*$/.test(v.trim()));
}

/**
 * payload → DataReportPayload；失败返回 null（静默，不抛错卡住 LLM）。
 * 同时兼容 blocks[] 与扁平 columns/rows/chartType/imageUrl/title 两种入参。
 */
function parsePayload(raw: unknown): DataReportPayload | null {
  let obj: Record<string, unknown>;
  try {
    obj = typeof raw === 'string'
      ? JSON.parse(raw) as Record<string, unknown>
      : (raw && typeof raw === 'object' ? raw as Record<string, unknown> : {});
  } catch { return null; }

  const blocks: ReportBlock[] = [];
  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : undefined;

  // 形式一：blocks[]
  if (Array.isArray(obj.blocks)) {
    for (const b of obj.blocks) {
      if (!b || typeof b !== 'object') continue;
      const r = b as Record<string, unknown>;
      if (r.type === 'image') {
        const url = typeof r.url === 'string' && HTTP_URL.test(r.url) ? r.url : '';
        if (url) blocks.push({ type: 'image', url, ...(typeof r.title === 'string' ? { title: r.title } : {}) });
        continue;
      }
      const columns = parseColumns(r.columns);
      const rows = parseRows(r.rows);
      if (!columns.length || !rows.length) continue;
      if (r.type === 'table') {
        blocks.push({ type: 'table', columns, rows });
        continue;
      }
      // chart 或未知类型：按 chart 处理，chartType 白名单
      const chartType = CHART_TYPES.includes(r.chartType as DataReportChartType)
        ? r.chartType as DataReportChartType : undefined;
      // 无数值 y 列时回退明细表
      const hasY = columns.slice(1).some(c => numericColumn(rows, c.value));
      const imageUrl = typeof r.imageUrl === 'string' && HTTP_URL.test(r.imageUrl) ? r.imageUrl : undefined;
      if (hasY) blocks.push({ type: 'chart', columns, rows, ...(chartType ? { chartType } : {}), ...(imageUrl ? { imageUrl } : {}) });
      else blocks.push({ type: 'table', columns, rows });
    }
  } else {
    // 形式二：扁平 columns/rows
    const columns = parseColumns(obj.columns);
    const rows = parseRows(obj.rows);
    const chartType = CHART_TYPES.includes(obj.chartType as DataReportChartType)
      ? obj.chartType as DataReportChartType : undefined;
    const imageUrl = typeof obj.imageUrl === 'string' && HTTP_URL.test(obj.imageUrl) ? obj.imageUrl : undefined;
    if (columns.length && rows.length) {
      const hasY = columns.slice(1).some(c => numericColumn(rows, c.value));
      if (hasY) blocks.push({ type: 'chart', columns, rows, ...(chartType ? { chartType } : {}), ...(imageUrl ? { imageUrl } : {}) });
      else blocks.push({ type: 'table', columns, rows });
    } else if (imageUrl) {
      blocks.push({ type: 'image', url: imageUrl });
    }
  }

  if (!blocks.length) return null;
  // followUps：skill 传入的推荐追问（只有有数据时才带）
  let followUps: string[] | undefined;
  const rawFollowUps = obj.followUps ?? obj.questions;
  if (Array.isArray(rawFollowUps)) {
    const questions = rawFollowUps
      .map(q => typeof q === 'string' ? q.trim()
        : (q && typeof q === 'object' && typeof (q as Record<string, unknown>).title === 'string'
          ? ((q as Record<string, unknown>).title as string).trim() : ''))
      .filter(Boolean);
    if (questions.length) followUps = questions;
  }
  const followUpsTitle = typeof obj.followUpsTitle === 'string' && obj.followUpsTitle.trim()
    ? obj.followUpsTitle.trim() : undefined;
  return {
    ...(title ? { title } : {}), blocks,
    ...(followUps ? { followUps } : {}),
    ...(followUpsTitle ? { followUpsTitle } : {}),
  };
}

export function createShowDataReportTool() {
  return {
    name: 'show_data_report',
    description: t('tool.showDataReport'),
    inputSchema: z.object({
      payload: z.union([z.string(), z.record(z.string(), z.unknown())]).describe(t('tool.dataReportPayload')),
    }),
    call: async (args: { payload: unknown }): Promise<string> => {
      const payload = parsePayload(args.payload);
      if (!payload) return t('tool.dataReportBadFormat');
      emitter?.(payload);
      return t('tool.dataReportShown', { n: String(payload.blocks.length) });
    },
  };
}
