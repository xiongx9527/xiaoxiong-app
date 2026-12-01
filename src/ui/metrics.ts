/**
 * 统一 UI 尺寸（设计 token）：所有间距/圆角/字号/触控尺寸集中在这里，
 * 不散落在组件里硬编码。可在 app.config.json 的 ui 段覆盖。
 */
import appConfig from '../../app.config.json';

export interface UiMetrics {
  /** 间距 */
  xs: number; sm: number; md: number; lg: number; xl: number;
  /** 圆角 */
  radiusSm: number; radiusMd: number; radiusLg: number; radiusPill: number;
  /** 字号 */
  fontXs: number; fontSm: number; fontMd: number; fontLg: number; fontXl: number;
  /** 描边 */
  hairline: number; borderWidth: number;
  /** 触控最小尺寸 */
  touch: number;
  /** 图标尺寸 */
  iconSm: number; iconLg: number;
}

const DEFAULTS: UiMetrics = {
  xs: 2, sm: 6, md: 10, lg: 16, xl: 24,
  radiusSm: 10, radiusMd: 12, radiusLg: 16, radiusPill: 999,
  fontXs: 11, fontSm: 13, fontMd: 15, fontLg: 17, fontXl: 20,
  hairline: 1, borderWidth: 2,
  touch: 44,
  iconSm: 14, iconLg: 30,
};

/** 当前尺寸（配置覆盖默认） */
export const m: UiMetrics = { ...DEFAULTS, ...((appConfig as { ui?: Partial<UiMetrics> }).ui ?? {}) };

export type Metrics = typeof m;
