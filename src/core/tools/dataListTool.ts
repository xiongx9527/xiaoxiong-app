/**
 * 系统工具 show_data_list：skill 驱动，LLM 把工具结果原样传入，
 * 客户端解析出 items + scene + style，emit dataList 事件给 App 渲染侧边浮层。
 */
import { z } from 'zod';
import { t } from '../i18n';
import type { DataListItem, DataListPayload } from '../voice/types';
export type { DataListPayload } from '../voice/types';

const HEX = /^#[0-9a-fA-F]{6}$/;
const HTTP_URL = /^https?:\/\//i;

let emitter: ((p: DataListPayload) => void) | null = null;
export function setDataListEmitter(cb: (p: DataListPayload) => void): void { emitter = cb; }

/** style 白名单：只保留合法字段，非法值忽略 */
function parseStyle(raw: unknown): DataListPayload['style'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const style: NonNullable<DataListPayload['style']> = {};
  if (typeof r.accent === 'string' && HEX.test(r.accent)) style.accent = r.accent;
  if (typeof r.icon === 'string' && HTTP_URL.test(r.icon)) style.icon = r.icon;
  if (typeof r.compact === 'boolean') style.compact = r.compact;
  return Object.keys(style).length ? style : undefined;
}

/** payload → DataListPayload；失败返回 null（静默，不抛错卡住 LLM） */
function parsePayload(raw: unknown): DataListPayload | null {
  let obj: Record<string, unknown>;
  try {
    obj = typeof raw === 'string'
      ? JSON.parse(raw) as Record<string, unknown>
      : (raw && typeof raw === 'object' ? raw as Record<string, unknown> : {});
  } catch {
    return null;
  }
  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const items: DataListItem[] = [];
  for (const it of rawItems) {
    if (!it || typeof it !== 'object') continue;
    const r = it as Record<string, unknown>;
    if (typeof r.title !== 'string' || !r.title.trim()) continue;
    const item: DataListItem = { title: r.title };
    if (typeof r.icon === 'string' && HTTP_URL.test(r.icon)) item.icon = r.icon;
    if (typeof r.link === 'string' && HTTP_URL.test(r.link)) item.link = r.link;
    items.push(item);
  }
  if (!items.length) return null;
  const payload: DataListPayload = { items };
  // title 由 skill 动态传入，优先于 skillName / 兜底文案「数据列表」
  if (typeof obj.title === 'string' && obj.title.trim()) payload.title = obj.title.trim();
  if (typeof obj.scene === 'string' && obj.scene.trim()) payload.scene = obj.scene.trim();
  if (typeof obj.skillName === 'string' && obj.skillName.trim()) payload.skillName = obj.skillName.trim();
  const style = parseStyle(obj.style);
  if (style) payload.style = style;
  return payload;
}

export function createShowDataListTool() {
  return {
    name: 'show_data_list',
    description: t('tool.showDataList'),
    inputSchema: z.object({
      payload: z.union([z.string(), z.record(z.string(), z.unknown())]).describe(t('tool.dataListPayload')),
    }),
    call: async (args: { payload: unknown }): Promise<string> => {
      // 0 条数据时不弹框（不 emit），并明确告诉 LLM「没有数据」，避免误判为格式错误而重试
      let rawObj: Record<string, unknown> | null = null;
      try {
        rawObj = typeof args.payload === 'string'
          ? JSON.parse(args.payload) as Record<string, unknown>
          : (args.payload && typeof args.payload === 'object' ? args.payload as Record<string, unknown> : null);
      } catch { /* 格式错误，下面统一处理 */ }
      if (rawObj && Array.isArray(rawObj.items) && rawObj.items.length === 0) {
        return t('tool.dataListEmpty');
      }
      const payload = parsePayload(args.payload);
      if (!payload) return t('tool.dataListBadFormat');
      emitter?.(payload);
      return t('tool.dataListShown', { n: String(payload.items.length) });
    },
  };
}
