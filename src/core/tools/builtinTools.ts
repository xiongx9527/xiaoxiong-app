/**
 * 内置工具（本地，设备内执行）：定位、时间。
 * 参照现有 gateway 的 currentLocationTool.ts：工具名固定不本地化，描述按语言本地化。
 *
 * 注册后 LLM（AgentScope/嵌入式 Node.js）可经 function calling 调用；
 * Skill 也可用 callTool 直接调用。
 */

import type { ToolRegistry } from '../ai/tools';
import { t, getLocale } from '../i18n';

export const LOCATION_TOOL_NAME = 'get_current_location';
export const TIME_TOOL_NAME = 'get_current_time';

export interface LocationInfo {
  latitude: number;
  longitude: number;
  address?: string;
  city?: string;
}

/** 位置提供方：由 App 注入（RN 定位模块或会话最近上报的位置） */
export type LocationProvider = () => LocationInfo | null;
/** 请求一次定位：App 可下发定位请求并等待上报 */
export type RequestLocation = () => Promise<LocationInfo | null>;

const LOCATION_DESC: Record<string, string> = {
  zh: '获取设备当前位置（经纬度、城市/地址）。用户问“我在哪”“附近”“现在的位置”等位置相关问题时调用，不要凭记忆回答。',
  en: 'Get the device current location (latitude, longitude, city/address). Call when the user asks where they are or about nearby places.',
};
const TIME_DESC: Record<string, string> = {
  zh: '获取当前本地时间（日期、时分、星期）。用户问“几点”“今天几号”“星期几”时调用，不要凭记忆回答。',
  en: 'Get current local time (date, hour/minute, weekday). Call when the user asks the time, date, or weekday.',
};

function desc(dict: Record<string, string>): string {
  const lang = (getLocale() || 'zh-CN').toLowerCase().split(/[-_]/)[0];
  return dict[lang] ?? dict.zh ?? Object.values(dict)[0];
}

export function formatLocation(loc: LocationInfo | null): string {
  if (!loc || typeof loc.latitude !== 'number' || typeof loc.longitude !== 'number') {
    return getLocale().startsWith('en')
      ? 'Current location unavailable (permission denied or no GPS).'
      : '当前位置未获取到（设备未授权定位或暂无 GPS 信号）。';
  }
  const where = loc.address || loc.city || '';
  const lat = loc.latitude.toFixed(4);
  const lng = loc.longitude.toFixed(4);
  if (getLocale().startsWith('en')) {
    return where ? `Current location: ${where} (${lat}, ${lng}).` : `Device location: ${lat}, ${lng}`;
  }
  return where ? `当前位置：${where}（纬度 ${lat}，经度 ${lng}）` : `纬度 ${lat}，经度 ${lng}（来自设备定位）`;
}

export function formatTime(now = new Date()): string {
  const date = now.toLocaleDateString(getLocale(), {
    year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'long',
  });
  const time = now.toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return getLocale().startsWith('en')
    ? `Current local time: ${date} ${time}`
    : `当前本地时间：${date} ${time}`;
}

/** 注册内置定位/时间工具；定位提供方缺省时返回"未获取到" */
export function registerBuiltinTools(
  tools: ToolRegistry,
  opts: { locationProvider?: LocationProvider; requestLocation?: RequestLocation } = {},
): void {
  tools.register({
    name: LOCATION_TOOL_NAME,
    description: desc(LOCATION_DESC),
    parameters: { type: 'object', properties: {} },
    source: 'local',
    execute: async () => {
      let loc = opts.locationProvider?.() ?? null;
      if ((!loc || typeof loc.latitude !== 'number') && opts.requestLocation) {
        loc = await opts.requestLocation();
      }
      return formatLocation(loc);
    },
  });

  tools.register({
    name: TIME_TOOL_NAME,
    description: desc(TIME_DESC),
    parameters: { type: 'object', properties: {} },
    source: 'local',
    execute: () => formatTime(),
  });
}
