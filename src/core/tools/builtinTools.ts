/**
 * 内置工具（本地，设备内执行）：定位、时间。
 * 所有面向用户/LLM 的描述与回复均走 i18n，不硬编码文案。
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

export type LocationProvider = () => LocationInfo | null;
export type RequestLocation = () => Promise<LocationInfo | null>;

export function formatLocation(loc: LocationInfo | null): string {
  if (!loc || typeof loc.latitude !== 'number' || typeof loc.longitude !== 'number') {
    return t('tool.locationMissing');
  }
  const where = loc.address || loc.city || '';
  const lat = loc.latitude.toFixed(4);
  const lng = loc.longitude.toFixed(4);
  return where
    ? t('tool.locationAt', { where, lat, lng })
    : t('tool.locationCoords', { lat, lng });
}

export function formatTime(now = new Date()): string {
  const date = now.toLocaleDateString(getLocale(), {
    year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'long',
  });
  const time = now.toLocaleTimeString(getLocale(), {
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  return t('tool.timeNow', { date, time });
}

/** 注册内置定位/时间工具；定位提供方缺省时返回"未获取到" */
export function registerBuiltinTools(
  tools: ToolRegistry,
  opts: { locationProvider?: LocationProvider; requestLocation?: RequestLocation } = {},
): void {
  tools.register({
    name: LOCATION_TOOL_NAME,
    description: t('tool.location'),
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
    description: t('tool.time'),
    parameters: { type: 'object', properties: {} },
    source: 'local',
    execute: () => formatTime(),
  });
}
