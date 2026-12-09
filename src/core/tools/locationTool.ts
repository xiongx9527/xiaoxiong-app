/**
 * 本地位置工具（拆成两个）：
 *  1) get_current_location — 只返回设备经纬度（天气/附近等只需坐标的场景用，不请求逆地理）
 *  2) reverse_geocode — 入参经纬度，返回可读城市/地址名（用户问「我在哪」「什么城市」用）
 * 权限只在工具被真正调用时请求，不在冷启动弹框打扰用户。
 * 文案统一走 i18n 字典（中英都有条目），工具内不做 isEn 三元。
 */
import { z } from 'zod';
import { Location } from 'expo-location/next';
import { t } from '../i18n';

// next API 默认 provider 在 GMS 不可用时自动回退到 Android 原生 LocationManager，
// 正好覆盖国内设备禁用 GMS 的情况；且 getPosition 自带缓存 + 超时，不会拖过 LLM 超时。

export const LOCATION_TOOL_NAME = 'get_current_location';
export const REVERSE_GEOCODE_TOOL_NAME = 'reverse_geocode';

/** 取设备经纬度（失败返回 null）。next API 内置 5 分钟缓存 + 5s 超时，避免拖过 LLM 超时 */
async function getCoords(): Promise<{ latitude: number; longitude: number } | null> {
  try {
    const perm = await Location.requestForegroundPermissions();
    if (!perm.granted) return null;
    const pos = await Location.getPosition({ maxCachedAge: 300, timeout: 5 });
    console.log('[LOCATION] next', pos ? 'ok' : 'null');
    return pos
      ? { latitude: pos.coordinates.latitude, longitude: pos.coordinates.longitude }
      : null;
  } catch {
    return null;
  }
}

/** 经纬度 → 可读地址（系统自带逆地理，无外部地图服务依赖）。 */
async function reverseGeocode(lat: number, lng: number): Promise<string | null> {
  try {
    const geo = await Location.reverseGeocode({ latitude: lat, longitude: lng });
    const a = geo[0];
    if (!a) return null;
    return a.city || a.name || a.formattedAddress || null;
  } catch {
    return null;
  }
}

/** 工具 1：获取当前经纬度（无入参，只坐标，不做逆地理）。 */
export function createCurrentLocationTool() {
  return {
    name: LOCATION_TOOL_NAME,
    description: t('tool.location'),
    inputSchema: z.object({}),
    call: async (): Promise<string> => {
      const coords = await getCoords();
      if (!coords) return t('tool.locationMissing');
      return t('tool.locationCoords', {
        lat: coords.latitude.toFixed(4),
        lng: coords.longitude.toFixed(4),
      });
    },
  };
}

/** 工具 2：经纬度 → 城市/地址名（入参 latitude/longitude）。 */
export function createReverseGeocodeTool() {
  return {
    name: REVERSE_GEOCODE_TOOL_NAME,
    description: t('tool.reverseGeocode'),
    inputSchema: z.object({
      latitude: z.string().describe(t('tool.geocodeLat')),
      longitude: z.string().describe(t('tool.geocodeLng')),
    }),
    call: async ({ latitude, longitude }: { latitude: string; longitude: string }): Promise<string> => {
      const lat = Number(latitude);
      const lng = Number(longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return t('tool.geocodeInvalid');
      const where = await reverseGeocode(lat, lng);
      if (!where) return t('tool.geocodeEmpty');
      return t('tool.geocodeResult', { where, lat: lat.toFixed(4), lng: lng.toFixed(4) });
    },
  };
}
