/**
 * 本地时间工具：返回设备当前日期/时间/星期/时区。
 * 参照 app-product 的工具写法（zod schema + name/description/call），但在 RN 本地执行。
 */
import { z } from 'zod';
import { getLocale, t } from '../i18n';

export const TIME_TOOL_NAME = 'get_current_time';

const WEEKDAYS_ZH = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const WEEKDAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** 创建「获取当前本地时间」工具；无入参，时间取自设备系统时钟。 */
export function createCurrentTimeTool() {
  const isEn = getLocale().startsWith('en');
  return {
    name: TIME_TOOL_NAME,
    description: isEn
      ? "Get the device's current local date and time (including weekday). Call when the user asks what time it is, today's date, or the weekday; do not answer from memory."
      : t('tool.time'),
    inputSchema: z.object({}),
    call: async (): Promise<string> => {
      const now = new Date();
      const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
      const weekday = isEn ? WEEKDAYS_EN[now.getDay()] : WEEKDAYS_ZH[now.getDay()];
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'unknown';
      return isEn
        ? `Current local time: ${date} ${time} (${weekday}, timezone ${tz}).`
        : `当前本地时间：${date} ${time}（${weekday}，时区 ${tz}）。`;
    },
  };
}
