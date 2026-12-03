/**
 * 设置页：独立全屏页面（带返回），卡片式布局。
 * 参照 app-product 的设置页风格：渐变导航 + 分组卡片 + 设置行 + 色板。
 */

import React, { useEffect, useState } from 'react';
import { Image, Modal, ScrollView, StatusBar, StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native';
import { getLocale, onLocaleChange, setLocale, t, type Locale } from '../core/i18n';
import { setTheme, useTheme, THEME_COLORS, type ThemeMode } from './theme';
import { getWakeConfig, setWakeConfig, onWakeConfigChange } from '../core/session/wakeConfig';
import appConfig from '../../app.config.json';
import { m } from './metrics';
import { fs, setFontScale, useFontScale, FONT_SCALE_OPTIONS, onFontScaleChange, getFontColorKey, setFontColor, FONT_COLORS, FONT_COLOR_KEYS, getFontWeightKey, setFontWeight, FONT_WEIGHTS, FONT_WEIGHT_KEYS } from '../core/fontConfig';
import { setBgMode, setBgImage, getBgImage, useBgMode, onBgModeChange, getGlowIntensity, setGlowIntensity, type BgMode, type GlowIntensity } from '../core/bgConfig';
import * as ImagePicker from 'expo-image-picker';
import { setOrbImage, getOrbImage, useOrbImage } from '../core/orbConfig';
import { isDebug, setDebug, onDebugChange } from '../core/debugConfig';
import { isThinkEnabled, setThinkEnabled, onThinkChange } from '../core/thinkConfig';
import { isAutoExitEnabled, setAutoExitEnabled, onAutoExitChange } from '../core/autoExitConfig';
import {
  isBargeInEnabled, setBargeInEnabled, onBargeInChange,
  getBargeInQueueLength, setBargeInQueueLength, BARGE_IN_QUEUE_OPTIONS,
} from '../core/bargeInConfig';
import { useLlmConfig, setLlmConfig, LLM_SLOW_OPTIONS, LLM_TIMEOUT_OPTIONS } from '../core/llmConfig';
import {
  getVadConfig, setVadConfig, onVadConfigChange, useVadConfig,
  VAD_ENDPOINT_OPTIONS, VAD_SENSITIVITY_OPTIONS, VAD_MAX_OPTIONS,
  VAD_NOISE_FACTOR_OPTIONS, VAD_FLOOR_OPTIONS,
} from '../core/vadConfig';

interface Props {
  visible: boolean;
  onClose: () => void;
}

/**
 * 分组卡片（独立到组件外 + memo）：定义在 SettingsSheet 内部会导致每次重渲染都重建组件类型，
 * TouchableOpacity 被卸载重挂、触摸事件丢失 → 表现为展开/收缩“不灵敏”。提到外部后稳定。
 */
const Group = React.memo(({ title, open, onToggle, cardBg, cardBorder, accent, fontSm, fontWeight, children }: {
  title: string;
  open: boolean;
  onToggle: () => void;
  cardBg: string;
  cardBorder: string;
  accent: string;
  fontSm: number;
  fontWeight: '300' | '400' | '600' | '700';
  children: React.ReactNode;
}) => (
  <View style={[styles.group, { backgroundColor: cardBg, borderColor: cardBorder }]}>
    <TouchableOpacity style={styles.groupHead} onPress={onToggle} activeOpacity={0.7}>
      <Text style={[styles.groupTitle, { color: accent, fontSize: fontSm, fontWeight }]}>{title}</Text>
      <Text style={[styles.chevron, { color: accent, transform: [{ rotate: open ? '90deg' : '-90deg' }] }]}>›</Text>
    </TouchableOpacity>
    {open ? <View style={styles.groupBody}>{children}</View> : null}
  </View>
));

export function SettingsSheet({ visible, onClose }: Props) {
  const { tokens, mode } = useTheme(); // mode 响应式，切换主题立即更新选中态
  const fontScale = useFontScale();
  const [fontColorKey, setFontColorKey] = useState(getFontColorKey());
  const [fontWeightKey, setFontWeightKey] = useState(getFontWeightKey());
  const [debug, setDebugState] = useState(isDebug());
  const [deepThink, setDeepThinkState] = useState(isThinkEnabled());
  const [autoExitEnabled, setAutoExitState] = useState(isAutoExitEnabled());
  const [bargeInEnabled, setBargeInState] = useState(isBargeInEnabled());
  const [bargeInQueueLen, setBargeInQueueLenState] = useState(getBargeInQueueLength());
  const vad = useVadConfig();
  const llmCfg = useLlmConfig();
  useEffect(() => onFontScaleChange(() => { setFontColorKey(getFontColorKey()); setFontWeightKey(getFontWeightKey()); }), []);
  useEffect(() => onDebugChange(() => setDebugState(isDebug())), []);
  useEffect(() => onThinkChange(() => setDeepThinkState(isThinkEnabled())), []);
  useEffect(() => onAutoExitChange(() => setAutoExitState(isAutoExitEnabled())), []);
  useEffect(() => onBargeInChange(() => {
    setBargeInState(isBargeInEnabled());
    setBargeInQueueLenState(getBargeInQueueLength());
  }), []);
  const bgMode = useBgMode();
  const [glowIntensity, setGlowIntensityState] = useState<GlowIntensity>(getGlowIntensity());
  useEffect(() => onBgModeChange(() => setGlowIntensityState(getGlowIntensity())), []);
  const [bgUri, setBgUri] = useState<string | null>(getBgImage());
  const [orbUri, setOrbUri] = useState<string | null>(getOrbImage());
  const [previewing, setPreviewing] = useState(false);
  useEffect(() => { if (visible) { setBgUri(getBgImage()); setOrbUri(getOrbImage()); } }, [visible]);
  /** 通用选图：source=camera|album，选到后回调 base64 data URI */
  const pickImage = async (source: 'camera' | 'album', onPicked: (uri: string) => void) => {
    const perm = source === 'camera'
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return;
    const res = source === 'camera'
      ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.55, base64: true })
      : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.55, base64: true });
    if (!res.canceled && res.assets?.[0]?.base64) onPicked(`data:image/jpeg;base64,${res.assets[0].base64}`);
  };

  const [, forceFont] = useState(0);
  useEffect(() => onFontScaleChange(() => forceFont(v => v + 1)), []);
  const [locale, setLoc] = useState<Locale>(getLocale());
  const [wake, setWake] = useState(getWakeConfig());
  // 分组展开状态（受控，避免组件内 useState 在重渲染时丢失）
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const toggleGroup = (title: string, defaultOpen: boolean) =>
    setOpenGroups(prev => ({ ...prev, [title]: !(prev[title] ?? defaultOpen) }));
  // 统一生成外部 Group 的 props（组件类型稳定，避免触摸中被卸载重挂）
  const groupProps = (title: string, defaultOpen = true) => ({
    title,
    open: openGroups[title] ?? defaultOpen,
    onToggle: () => toggleGroup(title, defaultOpen),
    cardBg: tokens.cardBg,
    cardBorder: tokens.cardBorder,
    accent: tokens.accent,
    fontSm: fs(m.fontSm),
    fontWeight: tokens.fontWeight,
  });

  useEffect(() => onLocaleChange(() => setLoc(getLocale())), []);
  useEffect(() => onWakeConfigChange(() => setWake(getWakeConfig())), []);
  useEffect(() => { if (visible) { setLoc(getLocale()); setWake(getWakeConfig()); } }, [visible]);

  if (!visible) return null;

  const selectedChip = (active: boolean) => ({
    borderColor: active ? tokens.accent : tokens.border,
    backgroundColor: active ? tokens.accent : 'transparent',
  });
  const chipText = (active: boolean) => ({ color: active ? '#fff' : tokens.textDim });

  /** 设置行：左侧标签，右侧选项 */
  const SettingRow = ({ label, hint, children, column }: { label: string; hint?: string; children: React.ReactNode; column?: boolean }) => (
    <View style={[styles.row, column && styles.rowColumn, { backgroundColor: tokens.cardBg, borderColor: tokens.cardBorder }]}>
      <View style={{ flexShrink: 1 }}>
        <Text style={[styles.rowLabel, { color: tokens.text, fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>{label}</Text>
        {hint ? <Text style={{ color: tokens.textMuted, fontSize: fs(m.fontXs), marginTop: 2 }}>{hint}</Text> : null}
      </View>
      <View style={styles.rowRight}>{children}</View>
    </View>
  );

  /** 秒数选项 */
  const SecondChips = ({ value, onSelect }: { value: number; onSelect: (ms: number) => void }) => (
    <View style={styles.chips}>
      {(appConfig.session?.wakeOptionsMs ?? [10000, 15000, 20000, 30000]).map(ms => {
        const sec = ms / 1000;
        return (
        <TouchableOpacity
          key={sec}
          onPress={() => onSelect(sec * 1000)}
          style={[styles.chip, selectedChip(value === ms)]}
        >
          <Text style={[styles.chipText, chipText(value === ms)]}>{sec}{t('unit.s')}</Text>
        </TouchableOpacity>
        );
      })}
    </View>
  );

  return (
    <>
    <View style={[styles.page, { backgroundColor: tokens.bg }]}>
      <StatusBar barStyle="light-content" />
      {/* 渐变导航栏 */}
      <View style={[styles.navBar, { backgroundColor: tokens.bg, borderBottomColor: tokens.border }]}>
        <TouchableOpacity onPress={onClose} style={styles.navBack} accessibilityRole="button" hitSlop={{ top: m.lg, bottom: m.lg, left: m.lg, right: m.lg }}>
          <Text style={{ color: tokens.accent, fontSize: m.fontLg + 8, lineHeight: m.fontLg + 8, fontWeight: '700' }}>‹</Text>
        </TouchableOpacity>
        <Text pointerEvents="none" style={[styles.navTitle, { color: tokens.accent }]}>{t('settings.title')}</Text>
        <View style={styles.navBack} />
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {/* 通用设置 */}
        <Group {...groupProps(t('settings.groupCommon'), true)}>
          <SettingRow label={t('settings.language')}>
            <View style={styles.chips}>
              {(['zh-CN', 'en-US'] as Locale[]).map(l => (
                <TouchableOpacity key={l} onPress={() => { void setLocale(l).catch(() => undefined); }} style={[styles.chip, selectedChip(locale === l)]}>
                  <Text style={[styles.chipText, chipText(locale === l)]}>
                    {l === 'zh-CN' ? t('settings.langZh') : t('settings.langEn')}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
          <View style={styles.settingBlock}>
            <Text style={[styles.blockLabel, { color: tokens.text, fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>{t('settings.theme')}</Text>
            <View style={styles.swatches}>
              {(Object.keys(THEME_COLORS) as ThemeMode[]).map(themeKey => {
                const c = THEME_COLORS[themeKey];
                const active = mode === themeKey;
                const labelKey = `settings.theme.${themeKey}`;
                return (
                  <TouchableOpacity
                    key={themeKey}
                    onPress={() => { void setTheme(themeKey).catch(() => undefined); }}
                    style={[
                      styles.swatch,
                      { backgroundColor: c.bgBase, borderColor: active ? tokens.accent : tokens.border },
                      active && { borderWidth: m.borderWidth + 1 },
                      !active && { opacity: 0.72 },
                    ]}
                  >
                    <View style={[styles.swatchGrad, { backgroundColor: c.accent }]} />
                    <Text style={[styles.swatchLabel, { color: '#e8eaf6', fontSize: m.fontXs, fontWeight: active ? '700' : '500' }]}>{t(labelKey)}</Text>
                    {active ? <View style={[styles.swatchBadge, { backgroundColor: tokens.accent }]}><Text style={styles.swatchCheck}>✓</Text></View> : null}
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
          <SettingRow label={t('settings.fontSize')}>
            <View style={styles.chips}>
              {FONT_SCALE_OPTIONS.map(scale => (
                <TouchableOpacity
                  key={scale}
                  onPress={() => { void setFontScale(scale).catch(() => undefined); }}
                  style={[styles.chip, selectedChip(fontScale === scale)]}
                >
                  <Text style={[styles.chipText, { ...chipText(fontScale === scale), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>{Math.round(scale * 100)}%</Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
          <SettingRow label={t('settings.fontColor')}>
            <View style={styles.chips}>
              {FONT_COLOR_KEYS.map(key => {
                const color = FONT_COLORS[key];
                const label = key === 'theme' ? t('settings.colorTheme')
                  : key === 'warm' ? t('settings.colorWarm')
                  : key === 'mint' ? t('settings.colorMint')
                  : key === 'sky' ? t('settings.colorSky') : t('settings.colorRose');
                return (
                  <TouchableOpacity
                    key={key}
                    onPress={() => { void setFontColor(key).then(() => setFontColorKey(key)).catch(() => undefined); }}
                    style={[styles.chip, selectedChip(fontColorKey === key)]}
                  >
                    <View style={styles.colorDotRow}>
                      <View style={[styles.colorDot, { backgroundColor: color ?? tokens.accent }]} />
                      <Text style={[styles.chipText, { ...chipText(fontColorKey === key), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>{label}</Text>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
          </SettingRow>
          <SettingRow label={t('settings.fontWeight')}>
            <View style={styles.chips}>
              {FONT_WEIGHT_KEYS.map(key => (
                <TouchableOpacity
                  key={key}
                  onPress={() => { void setFontWeight(key).then(() => setFontWeightKey(key)).catch(() => undefined); }}
                  style={[styles.chip, selectedChip(fontWeightKey === key)]}
                >
                  <Text style={[styles.chipText, { ...chipText(fontWeightKey === key), fontSize: fs(m.fontSm), fontWeight: FONT_WEIGHTS[key] }]}>
                    {key === 'thin' ? t('settings.weightThin') : key === 'normal' ? t('settings.weightNormal') : key === 'medium' ? t('settings.weightMedium') : t('settings.weightBold')}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
          {/* 背景设置（纯色/微光强度合并为一行） */}
          <SettingRow label={t('settings.groupBg')}>
            <View style={styles.chips}>
              {(['solid', 'gradient'] as const).map(v => {
                const active = v === 'solid' || v === 'gradient' ? bgMode === v : bgMode === 'glow' && glowIntensity === v;
                const label = v === 'solid' ? t('settings.bgSolid') : t('settings.bgGradient');
                return (
                  <TouchableOpacity
                    key={v}
                    onPress={() => {
                      void setBgMode(v).catch(() => undefined);
                    }}
                    style={[styles.chip, selectedChip(active)]}
                  >
                    <Text style={[styles.chipText, { ...chipText(active), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>{label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </SettingRow>
          <SettingRow label={t('settings.bgImage')}>
            {bgUri ? (
              <View style={styles.thumbRow}>
                <TouchableOpacity onPress={() => setPreviewing(true)} hitSlop={{ top: m.sm, bottom: m.sm, left: m.sm, right: m.sm }}>
                  <Image source={{ uri: bgUri }} style={[styles.thumb, { borderColor: tokens.border }]} />
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={async () => { await pickImage('album', async u => { await setBgImage(u); setBgUri(u); }); }}
                  style={[styles.chip, selectedChip(false), { paddingVertical: 4, paddingHorizontal: 10 }]}
                >
                  <Text style={[styles.chipText, { ...chipText(false), fontSize: m.fontXs, fontWeight: tokens.fontWeight }]}>更换</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => { void setBgImage(null).then(() => setBgUri(null)).catch(() => undefined); }}
                  style={styles.thumbClear}
                  hitSlop={{ top: m.sm, bottom: m.sm, left: m.sm, right: m.sm }}
                >
                  <Text style={styles.thumbClearText}>✕</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.chips}>
                <TouchableOpacity
                  onPress={async () => {
                    const perm = await ImagePicker.requestCameraPermissionsAsync();
                    if (!perm.granted) return;
                    const res = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.5, base64: true });
                    if (!res.canceled && res.assets?.[0]?.uri) {
                      await setBgImage(res.assets[0].base64 ?? res.assets[0].uri);
                      setBgUri(res.assets[0].uri);
                    }
                  }}
                  style={[styles.chip, selectedChip(false)]}
                >
                  <Text style={[styles.chipText, { ...chipText(false), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>{t('settings.bgCamera')}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={async () => {
                    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
                    if (!perm.granted) return;
                    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.5, base64: true });
                    if (!res.canceled && res.assets?.[0]?.uri) {
                      await setBgImage(res.assets[0].base64 ?? res.assets[0].uri);
                      setBgUri(res.assets[0].uri);
                    }
                  }}
                  style={[styles.chip, selectedChip(false)]}
                >
                  <Text style={[styles.chipText, { ...chipText(false), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>{t('settings.bgPick')}</Text>
                </TouchableOpacity>
              </View>
            )}
          </SettingRow>
          <SettingRow label={t('settings.orbAvatar')}>
            {orbUri ? (
              <View style={styles.thumbRow}>
                <Image source={{ uri: orbUri }} style={[styles.thumb, { borderColor: tokens.accent }]} />
                <TouchableOpacity
                  onPress={async () => { await pickImage('album', async u => { await setOrbImage(u); setOrbUri(u); }); }}
                  style={[styles.chip, selectedChip(false), { paddingVertical: 4, paddingHorizontal: 10 }]}
                >
                  <Text style={[styles.chipText, { ...chipText(false), fontSize: m.fontXs, fontWeight: tokens.fontWeight }]}>更换</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => { void setOrbImage(null).then(() => setOrbUri(null)).catch(() => undefined); }}
                  style={styles.thumbClear}
                  hitSlop={{ top: m.sm, bottom: m.sm, left: m.sm, right: m.sm }}
                >
                  <Text style={styles.thumbClearText}>✕</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.chips}>
                <TouchableOpacity
                  onPress={async () => {
                    const perm = await ImagePicker.requestCameraPermissionsAsync();
                    if (!perm.granted) return;
                    const res = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.7, base64: true });
                    if (!res.canceled && res.assets?.[0]?.base64) {
                      const u = `data:image/jpeg;base64,${res.assets[0].base64}`;
                      await setOrbImage(u); setOrbUri(u);
                    }
                  }}
                  style={[styles.chip, selectedChip(false)]}
                >
                  <Text style={[styles.chipText, { ...chipText(false), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>{t('settings.bgCamera')}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={async () => {
                    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
                    if (!perm.granted) return;
                    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.7, base64: true });
                    if (!res.canceled && res.assets?.[0]?.base64) {
                      const u = `data:image/jpeg;base64,${res.assets[0].base64}`;
                      await setOrbImage(u); setOrbUri(u);
                    }
                  }}
                  style={[styles.chip, selectedChip(false)]}
                >
                  <Text style={[styles.chipText, { ...chipText(false), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>{t('settings.bgPick')}</Text>
                </TouchableOpacity>
              </View>
            )}
          </SettingRow>
        </Group>

        {/* 唤醒设置 */}
        <Group {...groupProps(t('settings.groupWake'), false)}>
          <SettingRow label={t('settings.autoExit')} hint={t('settings.autoExitHint')}>
            <Switch
              value={autoExitEnabled}
              onValueChange={(v) => { void setAutoExitEnabled(v).then(() => setAutoExitState(v)).catch(() => undefined); }}
              trackColor={{ false: tokens.border, true: tokens.accent }}
              thumbColor={autoExitEnabled ? '#fff' : tokens.textMuted}
            />
          </SettingRow>
          {autoExitEnabled ? (
            <>
          <SettingRow label={t('settings.wakePrompt')} hint={t('settings.wakePromptHint')}>
            <SecondChips value={wake.promptMs} onSelect={ms => { void setWakeConfig(ms, wake.exitMs).catch(() => undefined); }} />
          </SettingRow>
          <SettingRow label={t('settings.wakeExit')} hint={t('settings.wakeExitHint')}>
            <SecondChips value={wake.exitMs} onSelect={ms => { void setWakeConfig(wake.promptMs, ms).catch(() => undefined); }} />
          </SettingRow>
            </>
          ) : null}
        </Group>

        {/* VAD 设置 */}
        <Group {...groupProps(t('settings.groupVad'), false)}>
          <SettingRow label={t('settings.vadEndpoint')} hint={t('settings.vadEndpointHint')}>
            <View style={styles.chips}>
              {VAD_ENDPOINT_OPTIONS.map(ms => (
                <TouchableOpacity key={ms} onPress={() => { void setVadConfig({ endpointMs: ms }).catch(() => undefined); }}
                  style={[styles.chip, selectedChip(vad.endpointMs === ms)]}>
                  <Text style={[styles.chipText, { ...chipText(vad.endpointMs === ms), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>{ms}{t('unit.ms')}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
          <SettingRow label={t('settings.vadSensitivity')} hint={t('settings.vadSensitivityHint')}>
            <View style={styles.chips}>
              {VAD_SENSITIVITY_OPTIONS.map(sens => (
                <TouchableOpacity key={sens} onPress={() => { void setVadConfig({ sensitivity: sens }).catch(() => undefined); }}
                  style={[styles.chip, selectedChip(vad.sensitivity === sens)]}>
                  <Text style={[styles.chipText, { ...chipText(vad.sensitivity === sens), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>
                    {sens === 'low' ? t('settings.sensLow') : sens === 'medium' ? t('settings.sensMedium') : t('settings.sensHigh')}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
          <SettingRow label={t('settings.vadNoiseFactor')} hint={t('settings.vadNoiseFactorHint')}>
            <View style={styles.chips}>
              {VAD_NOISE_FACTOR_OPTIONS.map(f => (
                <TouchableOpacity key={f} onPress={() => { void setVadConfig({ noiseFactor: f }).catch(() => undefined); }}
                  style={[styles.chip, selectedChip(vad.noiseFactor === f)]}>
                  <Text style={[styles.chipText, { ...chipText(vad.noiseFactor === f), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>{f.toFixed(1)}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
          <SettingRow label={t('settings.vadFloor')} hint={t('settings.vadFloorHint')}>
            <View style={styles.chips}>
              {VAD_FLOOR_OPTIONS.map(f => (
                <TouchableOpacity key={f} onPress={() => { void setVadConfig({ thresholdFloor: f }).catch(() => undefined); }}
                  style={[styles.chip, selectedChip(vad.thresholdFloor === f)]}>
                  <Text style={[styles.chipText, { ...chipText(vad.thresholdFloor === f), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>{f}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
          <SettingRow label={t('settings.vadMax')} hint={t('settings.vadMaxHint')}>
            <View style={styles.chips}>
              {VAD_MAX_OPTIONS.map(ms => (
                <TouchableOpacity key={ms} onPress={() => { void setVadConfig({ maxSpeechMs: ms }).catch(() => undefined); }}
                  style={[styles.chip, selectedChip(vad.maxSpeechMs === ms)]}>
                  <Text style={[styles.chipText, { ...chipText(vad.maxSpeechMs === ms), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>{ms / 1000}{t('unit.s')}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
          <SettingRow label={t('settings.bargeIn')} hint={t('settings.bargeInHint')}>
            <Switch
              value={bargeInEnabled}
              onValueChange={(v) => { void setBargeInEnabled(v).then(() => setBargeInState(v)).catch(() => undefined); }}
              trackColor={{ false: tokens.border, true: tokens.accent }}
              thumbColor={bargeInEnabled ? '#fff' : tokens.textMuted}
            />
          </SettingRow>
          {bargeInEnabled ? (
            <SettingRow label={t('settings.bargeInQueue')} hint={t('settings.bargeInQueueHint')}>
              <View style={styles.chips}>
                {BARGE_IN_QUEUE_OPTIONS.map(n => (
                  <TouchableOpacity key={n} onPress={() => { void setBargeInQueueLength(n).then(() => setBargeInQueueLenState(n)).catch(() => undefined); }}
                    style={[styles.chip, selectedChip(bargeInQueueLen === n)]}>
                    <Text style={[styles.chipText, { ...chipText(bargeInQueueLen === n), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>{n}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </SettingRow>
          ) : null}
          <SettingRow label={t('settings.vadFailPrompt')} hint={t('settings.vadFailPromptHint')}>
            <Switch
              value={vad.failurePromptEnabled}
              onValueChange={(v) => { void setVadConfig({ failurePromptEnabled: v }); }}
              trackColor={{ false: tokens.border, true: tokens.accent }}
              thumbColor={vad.failurePromptEnabled ? '#fff' : tokens.textMuted}
            />
          </SettingRow>
        </Group>

        {/* 推理设置 */}
        <Group {...groupProps(t('settings.groupThink'), false)}>
          <SettingRow label={t('settings.deepThink')} hint={t('settings.deepThinkHint')}>
            <Switch
              value={deepThink}
              onValueChange={(v) => { void setThinkEnabled(v).then(() => setDeepThinkState(v)).catch(() => undefined); }}
              trackColor={{ false: tokens.border, true: tokens.accent }}
              thumbColor={deepThink ? '#fff' : tokens.textMuted}
            />
          </SettingRow>
          <SettingRow label={t('settings.llmSlowMs')}>
            <View style={styles.chips}>
              {LLM_SLOW_OPTIONS.map(ms => (
                <TouchableOpacity key={ms} onPress={() => { void setLlmConfig({ slowPromptMs: ms }); }}
                  style={[styles.chip, selectedChip(llmCfg.slowPromptMs === ms)]}>
                  <Text style={[styles.chipText, { ...chipText(llmCfg.slowPromptMs === ms), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>{ms / 1000}{t('unit.s')}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
          <SettingRow label={t('settings.llmTimeout')}>
            <View style={styles.chips}>
              {LLM_TIMEOUT_OPTIONS.map(ms => (
                <TouchableOpacity key={ms} onPress={() => { void setLlmConfig({ llmTimeoutMs: ms }); }}
                  style={[styles.chip, selectedChip(llmCfg.llmTimeoutMs === ms)]}>
                  <Text style={[styles.chipText, { ...chipText(llmCfg.llmTimeoutMs === ms), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>{ms / 1000}{t('unit.s')}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
          <SettingRow label={t('settings.llmSlowOn')} hint={t('settings.llmSlowOnHint')}>
            <Switch
              value={llmCfg.slowPromptEnabled}
              onValueChange={(v) => { void setLlmConfig({ slowPromptEnabled: v }); }}
              trackColor={{ false: tokens.border, true: tokens.accent }}
              thumbColor={llmCfg.slowPromptEnabled ? '#fff' : tokens.textMuted}
            />
          </SettingRow>
          <SettingRow label={t('settings.llmErrorOn')} hint={t('settings.llmErrorOnHint')}>
            <Switch
              value={llmCfg.errorPromptEnabled}
              onValueChange={(v) => { void setLlmConfig({ errorPromptEnabled: v }); }}
              trackColor={{ false: tokens.border, true: tokens.accent }}
              thumbColor={llmCfg.errorPromptEnabled ? '#fff' : tokens.textMuted}
            />
          </SettingRow>
        </Group>

        {/* 其他设置 */}
        <Group {...groupProps(t('settings.groupOther'), false)}>
          <SettingRow label={t('settings.debugMode')}>
            <Switch
              value={debug}
              onValueChange={on => { void setDebug(on).then(() => setDebugState(on)).catch(() => undefined); }}
              trackColor={{ false: tokens.border, true: tokens.accent }}
              thumbColor={debug ? '#fff' : tokens.textMuted}
            />
          </SettingRow>
        </Group>

        <Text style={[styles.footnote, { color: tokens.textMuted, fontSize: fs(m.fontXs) }]}>{t('settings.hint')}</Text>
      </ScrollView>
    </View>
    <Modal visible={previewing} transparent onRequestClose={() => setPreviewing(false)}>
      <TouchableOpacity style={styles.previewBackdrop} activeOpacity={1} onPress={() => setPreviewing(false)}>
        {bgUri ? <Image source={{ uri: bgUri }} style={styles.previewImage} resizeMode="contain" /> : null}
        <Text style={styles.previewClose}>✕</Text>
      </TouchableOpacity>
    </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  navBar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: m.lg, paddingTop: m.lg + m.md, paddingBottom: m.md, borderBottomWidth: m.hairline,
  },
  navBack: { minWidth: m.touch + m.lg, alignItems: 'flex-start', zIndex: 2 },
  navTitle: { position: 'absolute', left: 0, right: 0, textAlign: 'center', fontSize: m.fontLg, fontWeight: '600' },
  content: { padding: m.md, gap: m.md, paddingBottom: m.xl * 2 },
  group: { padding: m.md, borderRadius: m.radiusMd, borderWidth: m.hairline, gap: m.sm },
  groupHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: m.xs },
  groupTitle: { fontSize: m.fontSm, fontWeight: '600', letterSpacing: 0.3 },
  chevron: { fontSize: m.fontLg + 6, lineHeight: m.fontLg + 6, fontWeight: '700' },
  groupBody: { gap: m.md },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: m.sm + m.xs, borderRadius: m.radiusSm, borderWidth: m.hairline },
  rowColumn: { flexDirection: 'column', alignItems: 'stretch', gap: m.md },
  rowLabel: { fontSize: m.fontSm, flexShrink: 0 },
  rowRight: { flexShrink: 0 },
  chips: { flexDirection: 'row', gap: m.sm, flexWrap: 'wrap' },
  colorDotRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  colorDot: { width: 10, height: 10, borderRadius: 5, borderWidth: 1, borderColor: 'rgba(255,255,255,0.3)' },
  thumbRow: { flexDirection: 'row', alignItems: 'center', gap: m.sm, height: 34 },
  thumb: { width: 32, height: 32, borderRadius: m.radiusSm, borderWidth: m.hairline },
  thumbClear: { width: 26, height: 26, borderRadius: 13, backgroundColor: 'rgba(220,53,69,0.9)', alignItems: 'center', justifyContent: 'center' },
  thumbClearText: { color: '#fff', fontSize: m.fontSm, fontWeight: '700' },
  previewBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.92)', justifyContent: 'center', alignItems: 'center' },
  previewImage: { width: '100%', height: '80%' },
  previewClose: { position: 'absolute', top: 50, right: 20, color: '#fff', fontSize: m.fontLg },
  chip: { paddingVertical: m.sm - m.xs, paddingHorizontal: m.md + m.xs, borderRadius: m.radiusPill, borderWidth: m.hairline },
  chipText: { fontSize: m.fontSm },
  settingBlock: { gap: m.sm },
  blockLabel: { fontSize: m.fontSm },
  swatches: { flexDirection: 'row', gap: m.sm },
  swatch: { flex: 1, minWidth: 0, height: m.touch, borderRadius: m.radiusSm, borderWidth: m.borderWidth, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  swatchGrad: { position: 'absolute', top: 0, left: 0, right: 0, height: m.lg + m.xs, opacity: 0.7 },
  swatchBadge: { position: 'absolute', top: m.xs, right: m.xs, width: m.iconSm, height: m.iconSm, borderRadius: m.iconSm / 2, alignItems: 'center', justifyContent: 'center' },
  swatchDot: { width: m.iconSm, height: m.iconSm, borderRadius: m.iconSm / 2 },
  swatchLabel: { fontSize: m.fontSm, fontWeight: '600' },
  swatchCheck: { fontSize: m.fontXs - 2, fontWeight: '700', color: '#fff' },
  footnote: { fontSize: m.fontXs, lineHeight: 1.5, textAlign: 'center', marginTop: m.xs },
});
