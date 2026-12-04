/**
 * 本地位置工具（拆成两个）：
 *  1) get_current_location — 只返回设备经纬度（天气/附近等只需坐标的场景用，不请求逆地理）
 *  2) reverse_geocode — 入参经纬度，返回可读城市/地址名（用户问「我在哪」「什么城市」用）
 * 权限只在工具被真正调用时请求，不在冷启动弹框打扰用户。
 */
import { z } from 'zod';
import * as Location from 'expo-location';
import { getLocale, t } from '../i18n';

export const LOCATION_TOOL_NAME = 'get_current_location';
export const REVERSE_GEOCODE_TOOL_NAME = 'reverse_geocode';

/** 取设备经纬度（失败返回 null）。 */
async function getCoords(): Promise<{ latitude: number; longitude: number } | null> {
  try {
    const perm = await Location.requestForegroundPermissionsAsync();
    if (!perm.granted) return null;
    const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    return { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
  } catch {
    return null;
  }
}

/** 经纬度 → 可读地址（系统自带逆地理，无外部地图服务依赖）。 */
async function reverseGeocode(lat: number, lng: number): Promise<string | null> {
  try {
    const geo = await Location.reverseGeocodeAsync({ latitude: lat, longitude: lng });
    const a = geo[0];
    if (!a) return null;
    return [a.city, a.district, a.street].filter(Boolean).join('') || a.region || null;
  } catch {
    return null;
  }
}

/** 工具 1：获取当前经纬度（无入参，只坐标，不做逆地理）。 */
export function createCurrentLocationTool() {
  const isEn = getLocale().startsWith('en');
  return {
    name: LOCATION_TOOL_NAME,
    description: isEn
      ? "Get the device current latitude/longitude. Call for weather, nearby places or location questions. Returns coordinates only; call reverse_geocode for a place name."
      : t('tool.location'),
    inputSchema: z.object({}),
    call: async (): Promise<string> => {
      const coords = await getCoords();
      if (!coords) return isEn ? 'Location unavailable.' : t('tool.locationMissing');
      const lat = coords.latitude.toFixed(4);
      const lng = coords.longitude.toFixed(4);
      return isEn
        ? `Device location: latitude ${lat}, longitude ${lng}.`
        : `设备位置：纬度 ${lat}，经度 ${lng}。`;
    },
  };
}

/** 工具 2：经纬度 → 城市/地址名（入参 latitude/longitude）。 */
export function createReverseGeocodeTool() {
  const isEn = getLocale().startsWith('en');
  return {
    name: REVERSE_GEOCODE_TOOL_NAME,
    description: isEn
      ? "Convert latitude/longitude to a readable city/address name. Requires latitude and longitude. For 'where am I', call get_current_location first, then this tool."
      : t('tool.reverseGeocode'),
    inputSchema: z.object({
      latitude: z.string().describe('纬度'),
      longitude: z.string().describe('经度'),
    }),
    call: async ({ latitude, longitude }: { latitude: string; longitude: string }): Promise<string> => {
      const lat = Number(latitude);
      const lng = Number(longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        return isEn ? 'Invalid coordinates.' : '经纬度无效。';
      }
      const where = await reverseGeocode(lat, lng);
      if (!where) return isEn ? 'No place name found.' : t('tool.geocodeEmpty');
      return isEn
        ? `That coordinate is in: ${where} (lat ${lat.toFixed(4)}, lng ${lng.toFixed(4)}).`
        : t('tool.geocodeResult', { where, lat: lat.toFixed(4), lng: lng.toFixed(4) });
    },
  };
}
