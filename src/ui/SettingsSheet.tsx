/**
 * 设置页：独立全屏页面（带返回），卡片式布局。
 * 参照 app-product 的设置页风格：渐变导航 + 分组卡片 + 设置行 + 色板。
 */

import React, { memo, useEffect, useMemo, useState } from 'react';
import { Alert, Image, Linking, Modal, Platform, ScrollView, StatusBar, StyleSheet, Switch, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { sqlite } from '../core/storage/sqliteBridge';
import { APP_ENV, APP_VERSION } from '../config';
import { getLocale, onLocaleChange, setLocale, t, type Locale } from '../core/i18n';
import { setTheme, useTheme, THEME_COLORS, type ThemeMode } from './theme';
import { RangeSlider } from './RangeSlider';
import { resetAllSettings } from '../core/resetConfig';
import RNRestart from 'react-native-restart';
import { getWakeConfig, setWakeConfig, onWakeConfigChange } from '../core/session/wakeConfig';
import appConfig from '../../app.config.json';
import { m } from './metrics';
import { fs, setFontScale, useFontScale, FONT_SCALE_OPTIONS, onFontScaleChange, getFontColorKey, setFontColor, FONT_COLORS, FONT_COLOR_KEYS, getFontWeightKey, setFontWeight, FONT_WEIGHTS, FONT_WEIGHT_KEYS } from '../core/fontConfig';
import { setBgMode, setBgImage, useBgMode, useBgImage, useBgThumb, onBgModeChange, getGlowIntensity, setGlowIntensity, type BgMode, type GlowIntensity } from '../core/bgConfig';
import { setHistoryDays, useHistoryDays, HISTORY_DAY_OPTIONS } from '../core/historyConfig';
import * as ImagePicker from 'expo-image-picker';
import { isDebug, setDebug, onDebugChange } from '../core/debugConfig';
import { isAutoExitEnabled, setAutoExitEnabled, onAutoExitChange } from '../core/autoExitConfig';
import {
  getVadConfig, setVadConfig, onVadConfigChange, useVadConfig,
  VAD_SENSITIVITY_OPTIONS, VAD_MIN_SPEECH_OPTIONS,
} from '../core/vadConfig';
import {
  useTtsConfig, setTtsConfig,
  TTS_POOL_OPTIONS, TTS_TIMEOUT_OPTIONS, TTS_WAITERS_OPTIONS, TTS_IDLE_OPTIONS,
} from '../core/ttsConfig';
import { usePromptTtsConfig, setPromptTtsConfig } from '../core/promptTtsConfig';
import { getCacheStats, clearCache, formatBytes, type CacheKind, type CacheStat } from '../core/cacheManager';
import {
  useLlmConfig, setLlmConfig,
  LLM_SLOW_OPTIONS, LLM_TIMEOUT_OPTIONS,
} from '../core/llmConfig';
import { useMcpConfig, setMcpUrl, getDefaultMcpPath, fetchMcpInstances, buildMcpPathForInstance, type McpInstance } from '../core/mcpConfig';
import { useApiKeyValue, setApiKeyValue } from '../core/apiKeyConfig';
import { clearOAuthAll } from '../core/auth/oauthToken';
import { clearMcpOAuthCache, initializeMcpNow } from '../core/tools/mcpTool';
import { createLocalToolkit } from '../core/tools';
import { refreshSkillsNow } from '../core/tools/remoteSkill';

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

/**
 * 背景图缩略图：关键——不消费任何 React Context（尤其 useTheme）。
 * App 的 debug 定时器每秒重渲染，theme context value 每次都是新对象，会绕过 memo 强制重渲染
 * 所有 useTheme() 消费者 → Image 反复重载 → "有图↔空白框"闪动。
 * 此组件只订阅 bgConfig（低频），source 用模块级缓存保证引用永久稳定。
 */
const thumbSourceCache = new Map<string, { uri: string }>();
function stableThumbSource(uri: string | null): { uri: string } | undefined {
  if (!uri) return undefined;
  let s = thumbSourceCache.get(uri);
  if (!s) { s = { uri }; thumbSourceCache.set(uri, s); }
  return s;
}
const BgThumb = memo(function BgThumb() {
  const uri = useBgThumb();
  const source = stableThumbSource(uri); // 不调 useTheme，不接收 props，引用永久稳定
  if (!source) return <View style={[styles.thumb, { borderColor: 'rgba(255,255,255,0.1)' }]} />;
  return <Image source={source} style={styles.thumb} />;
});

interface ReleaseAsset { name: string; browser_download_url: string }
interface ReleaseInfo { tag_name: string; name: string | null; body: string | null; html_url: string; published_at: string | null; prerelease?: boolean; draft?: boolean; assets?: ReleaseAsset[] }

/** 从 release assets 取适合当前平台的安装包链接，没有则跳 release 页 */
function releaseDownloadUrl(r: ReleaseInfo): string {
  const assets = r.assets ?? [];
  const ext = Platform.OS === 'android' ? '.apk' : '.ipa';
  const hit = assets.find(a => a.name.toLowerCase().endsWith(ext));
  return hit?.browser_download_url || r.html_url;
}

/** 按环境拉取 GitHub Releases：pro 只看正式版，dev/test 只看预发布 */
async function fetchReleases(signal: AbortSignal): Promise<ReleaseInfo[]> {
  const res = await fetch('https://api.github.com/repos/xiongx9527/xiaoxiong-app/releases', {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'xiaoxiong-app' },
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json() as ReleaseInfo[];
  const all = Array.isArray(data) ? data.filter(r => !r.draft) : [];
  const wantPre = APP_ENV !== 'pro';
  return all.filter(r => !!r.prerelease === wantPre).slice(0, 10);
}

/** 版本比较：v1.1.0 > 1.0.0，忽略 tag 前缀与非数字段 */
function isNewerVersion(tag: string, current: string): boolean {
  const parse = (s: string) => s.replace(/^v/i, '').split(/[.\-]/).slice(0, 3).map(n => Number(n) || 0);
  const a = parse(tag), b = parse(current);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) > (b[i] ?? 0)) return true;
    if ((a[i] ?? 0) < (b[i] ?? 0)) return false;
  }
  return false;
}

/** 更新说明：拉取 GitHub Releases 显示，点条目跳浏览器 */
const ChangelogModal = memo(function ChangelogModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { tokens: tc } = useTheme();
  const [releases, setReleases] = useState<ReleaseInfo[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!visible) return;
    setLoading(true);
    setFailed(false);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    fetchReleases(ctrl.signal)
      .then(data => setReleases(data))
      .catch(() => setFailed(true))
      .finally(() => { clearTimeout(timer); setLoading(false); });
    return () => { ctrl.abort(); clearTimeout(timer); };
  }, [visible]);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.changelogRoot, { backgroundColor: tc.bg }]}>
        <View style={[styles.modalHead, { borderBottomColor: tc.cardBorder }]}>
          <TouchableOpacity onPress={onClose} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Text style={{ color: tc.accent, fontSize: 16 }}>‹ {t('card.back')}</Text>
          </TouchableOpacity>
          <Text style={{ color: tc.accent, fontSize: m.fontLg, fontWeight: '600' }}>{t('settings.changelog')}</Text>
          <View style={{ width: 40 }} />
        </View>
        <ScrollView style={styles.changelogBody}>
          {loading ? <Text style={[styles.changelogText, { color: tc.textDim }]}>{t('settings.changelogLoad')}</Text> : null}
          {failed ? <Text style={[styles.changelogText, { color: tc.textDim }]}>{t('settings.changelogFail')}</Text> : null}
          {!loading && !failed && releases?.length === 0 ? <Text style={[styles.changelogText, { color: tc.textDim }]}>{t('settings.changelogEmpty')}</Text> : null}
          {releases?.map(r => (
            <View key={r.tag_name} style={[styles.releaseCard, { backgroundColor: tc.cardBg, borderColor: tc.cardBorder }]}>
              <TouchableOpacity onPress={() => { void Linking.openURL(r.html_url); }}>
                <Text style={[styles.releaseTitle, { color: tc.text }]}>{r.name || r.tag_name}</Text>
                <Text style={[styles.releaseDate, { color: tc.textDim }]}>{r.tag_name}{r.published_at ? ` · ${r.published_at.slice(0, 10)}` : ''}</Text>
                {r.body ? <Text style={[styles.releaseBody, { color: tc.textMuted }]}>{r.body}</Text> : null}
              </TouchableOpacity>
              <TouchableOpacity style={[styles.downloadBtn, { borderColor: tc.accent }]} onPress={() => { void Linking.openURL(releaseDownloadUrl(r)); }}>
                <Text style={[styles.downloadBtnText, { color: tc.accent }]}>{t('settings.download')}</Text>
              </TouchableOpacity>
            </View>
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
});

export function SettingsSheet({ visible, onClose }: Props) {
  const { tokens, mode } = useTheme(); // mode 响应式，切换主题立即更新选中态
  const fontScale = useFontScale();
  const [fontColorKey, setFontColorKey] = useState(getFontColorKey());
  const [fontWeightKey, setFontWeightKey] = useState(getFontWeightKey());
  const [debug, setDebugState] = useState(isDebug());
  const historyDays = useHistoryDays();
  const [autoExitEnabled, setAutoExitState] = useState(isAutoExitEnabled());
  const vad = useVadConfig();
  const tts = useTtsConfig();
  const promptTts = usePromptTtsConfig();
  const llmCfg = useLlmConfig();
  const mcpCfg = useMcpConfig();
  const [mcpDraft, setMcpDraft] = useState(mcpCfg.override);
  const [mcpInstances, setMcpInstances] = useState<McpInstance[]>([]);
  const [mcpFetching, setMcpFetching] = useState(false);
  const [mcpPickerOpen, setMcpPickerOpen] = useState(false);
  // MCP「初始化」单按钮：一次完成强制重连 + 工具发现 + 技能刷新，结果只在弹框展示
  const [mcpBusy, setMcpBusy] = useState(false);
  const initMcp = () => {
    if (mcpBusy) return;
    setMcpBusy(true);
    void (async () => {
      try {
        const s = await initializeMcpNow(createLocalToolkit(), true);
        const sk = await refreshSkillsNow();
        const tail = sk.count
          ? t('settings.mcpSkillResult', { count: String(sk.count), source: sk.source })
          : (sk.error ? t('settings.mcpSkillFail', { msg: sk.error }) : t('settings.mcpSkillEmpty'));
        const detail = [
          s.ready ? t('settings.mcpReady') : t('settings.mcpNotReady'),
          t('settings.mcpToolCount', { count: String(s.tools) }),
          t('settings.mcpResourceCount', { count: String(s.resources) }),
          tail,
        ].join(' · ');
        Alert.alert(t('settings.mcpInit'), s.error ? `${t('settings.mcpToolFail', { msg: s.error })}\n${detail}` : detail);
      } catch (e) {
        Alert.alert(t('settings.mcpInit'), t('settings.mcpActionFail', { msg: (e as Error)?.message?.slice(0, 80) ?? '' }));
      } finally {
        setMcpBusy(false);
      }
    })();
  };
  const apiKey = useApiKeyValue();
  const [apiKeyDraft, setApiKeyDraft] = useState(apiKey);
  useEffect(() => { setApiKeyDraft(apiKey); }, [apiKey]);
  // override 异步加载完成后同步一次到输入框（之后只在外部改变时同步，不打扰用户输入）
  useEffect(() => { setMcpDraft(mcpCfg.override); }, [mcpCfg.override]);
  useEffect(() => onFontScaleChange(() => { setFontColorKey(getFontColorKey()); setFontWeightKey(getFontWeightKey()); }), []);
  useEffect(() => onDebugChange(() => setDebugState(isDebug())), []);
  useEffect(() => onAutoExitChange(() => setAutoExitState(isAutoExitEnabled())), []);
  // 手动检查新版本：点版本行的「获取最新版本」按钮触发，发现则在版本行显示标记
  const [checkingVersion, setCheckingVersion] = useState(false);
  const checkLatestVersion = () => {
    if (checkingVersion) return;
    setCheckingVersion(true);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    fetchReleases(ctrl.signal)
      .then(list => {
        const latest = list[0];
        setNewVersionTag(latest && isNewerVersion(latest.tag_name, APP_VERSION) ? latest.tag_name : null);
        setVersionCheckResult(latest ? (isNewerVersion(latest.tag_name, APP_VERSION) ? 'new' : 'current') : 'empty');
      })
      .catch(() => { setVersionCheckResult('fail'); })
      .finally(() => { clearTimeout(timer); setCheckingVersion(false); });
  };
  const [versionCheckResult, setVersionCheckResult] = useState<'new' | 'current' | 'empty' | 'fail' | null>(null);
  const bgMode = useBgMode();
  const bgUri = useBgThumb(); // 缩略图专用：小图，避免小 Image 反复解码原图大图
  const bgFull = useBgImage(); // 原图：预览大图用
  // 稳定 Image source：source={{uri}} 每次父组件重渲染都是新对象，RN 会重新加载大图导致缩略图闪动
  const bgImageSource = useMemo(() => (bgFull ? { uri: bgFull } : undefined), [bgFull]);
  const [glowIntensity, setGlowIntensityState] = useState<GlowIntensity>(getGlowIntensity());
  useEffect(() => onBgModeChange(() => setGlowIntensityState(getGlowIntensity())), []);
  const [previewing, setPreviewing] = useState(false);
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [newVersionTag, setNewVersionTag] = useState<string | null>(null);
  /** 缓存占用（提示音 TTS 缓存 + 语音临时文件），打开设置时刷新 */
  const [cacheStats, setCacheStats] = useState<CacheStat[]>([]);
  /** 应用背景图：data URI 存一份；缩略图闪动由 BgThumb 自订阅 hook 隔离父组件重渲染解决 */
  const applyBg = async (fullDataUri: string) => {
    await setBgImage(fullDataUri);
  };
  /** 通用选图：source=camera|album，选到后回调 base64 data URI */
  const pickImage = async (source: 'camera' | 'album', onPicked: (uri: string) => void) => {
    const perm = source === 'camera'
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return;
    const res = source === 'camera'
      ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.4, base64: true })
      : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.4, base64: true });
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
  useEffect(() => {
    if (!visible) return;
    setLoc(getLocale());
    setWake(getWakeConfig());
    try { setCacheStats(getCacheStats()); } catch { /* 读取失败显示空 */ }
  }, [visible]);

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

  /** 缓存占用文案：大小 + 文件数；空时显示「无缓存」 */
  const cacheSize = (kind: CacheKind): string => {
    const s = cacheStats.find(x => x.kind === kind);
    if (!s || s.files === 0) return t('settings.cacheEmpty');
    return `${formatBytes(s.bytes)} · ${s.files}`;
  };
  const confirmClearCache = (kind: CacheKind | 'all') => {
    Alert.alert(t('settings.cacheClearConfirmTitle'), t('settings.cacheClearConfirmMsg'), [
      { text: t('tool.openLinkCancel'), style: 'cancel' },
      {
        text: t('settings.cacheClear'),
        style: 'destructive',
        onPress: () => {
          try { clearCache(kind); } catch { /* ignore */ }
          try { setCacheStats(getCacheStats()); } catch { /* ignore */ }
          Alert.alert(t('settings.cacheCleared'));
        },
      },
    ]);
  };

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
        <Group {...groupProps(t('settings.groupCommon'), false)}>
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
          {/* 5 个带色点的 chip 比「字体大小」宽，row 模式会挤掉左侧标题并换行；改 column 独占一行 */}
          <SettingRow label={t('settings.fontColor')} column>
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
                  <BgThumb />
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={async () => { await pickImage('album', async u => { await applyBg(u); }); }}
                  style={[styles.chip, selectedChip(false), { paddingVertical: 4, paddingHorizontal: 10 }]}
                >
                  <Text style={[styles.chipText, { ...chipText(false), fontSize: m.fontXs, fontWeight: tokens.fontWeight }]}>更换</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => { void setBgImage(null).catch(() => undefined); }}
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
                    const res = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.4, base64: true });
                    if (!res.canceled && res.assets?.[0]?.base64) {
                      await applyBg(`data:image/jpeg;base64,${res.assets[0].base64}`);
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
                    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.4, base64: true });
                    if (!res.canceled && res.assets?.[0]?.base64) {
                      await applyBg(`data:image/jpeg;base64,${res.assets[0].base64}`);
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
          {/* 6 个 chip 比其它行宽得多，row 模式会把 hint 挤成窄条换行十几行、卡片被撑巨大；改 column 独占一行 */}
          <SettingRow label={t('settings.vadMinSpeech')} hint={t('settings.vadMinSpeechHint')} column>
            <View style={styles.chips}>
              {VAD_MIN_SPEECH_OPTIONS.map(ms => (
                <TouchableOpacity key={ms} onPress={() => { void setVadConfig({ minSpeechMs: ms }).catch(() => undefined); }}
                  style={[styles.chip, selectedChip(vad.minSpeechMs === ms)]}>
                  <Text style={[styles.chipText, { ...chipText(vad.minSpeechMs === ms), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>
                    {ms === 0 ? t('settings.vadMinSpeechOff') : `${ms}${t('settings.vadMinSpeechUnit')}`}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
          <SettingRow label={t('settings.vadPauseSubmit')} hint={t('settings.vadPauseSubmitHint')} column>
            <RangeSlider
              min={200} max={3000} step={100}
              lower={vad.pauseMs} upper={vad.submitMs}
              onLowerChange={ms => { void setVadConfig({ pauseMs: ms }).catch(() => undefined); }}
              onUpperChange={ms => { void setVadConfig({ submitMs: ms }).catch(() => undefined); }}
              activeColor={tokens.accent}
              lowerColor={tokens.accent}
              upperColor="#ff8c42"
              trackColor={tokens.border}
            />
            <View style={styles.rangeLabels}>
              <Text style={[styles.rangeLabel, { color: tokens.accent }]}>{t('settings.vadPause', { n: String(vad.pauseMs) })}</Text>
              <Text style={[styles.rangeLabel, { color: '#ff8c42' }]}>{t('settings.vadSubmit', { n: String(vad.submitMs) })}</Text>
            </View>
          </SettingRow>
        </Group>

        {/* MCP 配置 */}
        <Group {...groupProps(t('settings.groupMcp'), false)}>
          <View style={[styles.row, styles.rowColumn, { backgroundColor: tokens.cardBg, borderColor: tokens.cardBorder }]}>
            <Text style={[styles.rowLabel, { color: tokens.text, fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>{t('settings.mcpUrl')}</Text>
            <Text style={{ color: tokens.textMuted, fontSize: fs(m.fontXs), marginTop: 2 }}>{t('settings.mcpUrlHint')}</Text>
            {/* 下拉框：点框体展开选项（默认 + 服务端实例），选中即保存 */}
            <TouchableOpacity
              onPress={() => {
                const next = !mcpPickerOpen;
                setMcpPickerOpen(next);
                if (next && mcpInstances.length === 0) {
                  setMcpFetching(true);
                  void fetchMcpInstances().then(list => {
                    setMcpInstances(list);
                    setMcpFetching(false);
                    if (list.length === 0) Alert.alert(t('oauth.requested'), t('settings.mcpNoInstances'));
                  });
                }
              }}
              style={[styles.mcpInput, { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderColor: tokens.cardBorder, backgroundColor: tokens.bg }]}>
              <Text style={{ color: mcpDraft ? tokens.text : tokens.textMuted, fontSize: fs(m.fontSm), flexShrink: 1 }}>
                {mcpDraft || `${t('settings.mcpDefault')} ${getDefaultMcpPath()}`}
              </Text>
              <Text style={{ color: tokens.textDim, fontSize: fs(m.fontSm) }}>{mcpFetching ? t('settings.mcpFetching') : (mcpPickerOpen ? '▴' : '▾')}</Text>
            </TouchableOpacity>
            {mcpPickerOpen ? (
              <View style={{ marginTop: 6, borderWidth: m.hairline, borderColor: tokens.cardBorder, borderRadius: m.radiusSm, padding: m.sm }}>
                {/* 默认选项 */}
                <TouchableOpacity
                  onPress={() => { void setMcpUrl('').catch(() => undefined); setMcpDraft(''); setMcpPickerOpen(false); }}
                  style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8 }}>
                  <View style={{ flexShrink: 1 }}>
                    <Text style={{ color: tokens.text, fontSize: fs(m.fontSm) }}>{t('settings.mcpUseDefault')}</Text>
                    <Text style={{ color: tokens.textMuted, fontSize: fs(m.fontXs) }}>{getDefaultMcpPath()}</Text>
                  </View>
                  {!mcpDraft ? <Text style={{ color: tokens.accent, fontSize: fs(m.fontSm) }}>✓</Text> : null}
                </TouchableOpacity>
                {/* 服务端实例选项 */}
                {mcpInstances.map(inst => {
                  const path = buildMcpPathForInstance(inst.slug);
                  return (
                    <TouchableOpacity
                      key={inst.slug}
                      onPress={() => { void setMcpUrl(path).catch(() => undefined); setMcpDraft(path); setMcpPickerOpen(false); }}
                      style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8 }}>
                      <View style={{ flexShrink: 1 }}>
                        <Text style={{ color: tokens.text, fontSize: fs(m.fontSm) }}>{inst.name}（{inst.slug}）</Text>
                        {inst.description ? <Text style={{ color: tokens.textMuted, fontSize: fs(m.fontXs) }}>{inst.description}</Text> : null}
                      </View>
                      {mcpDraft === path ? <Text style={{ color: tokens.accent, fontSize: fs(m.fontSm) }}>✓</Text> : null}
                    </TouchableOpacity>
                  );
                })}
              </View>
            ) : null}
          </View>
          {/* 单个实心「初始化」按钮：点击后结果只在弹框展示，行内不留文字 */}
          <TouchableOpacity
            onPress={initMcp}
            disabled={mcpBusy}
            activeOpacity={0.7}
            style={[styles.mcpInitBtn, { backgroundColor: mcpBusy ? 'rgba(255,107,107,0.45)' : '#ff6b6b' }]}
          >
            <Text style={styles.mcpInitBtnText}>
              {mcpBusy ? t('settings.mcpBusy') : `↻ ${t('settings.mcpInit')}`}
            </Text>
          </TouchableOpacity>
        </Group>

        {/* 回答设置：思考慢提示 + 回答超时 */}
        <Group {...groupProps(t('settings.groupReply'), false)}>
          <SettingRow label={t('settings.llmSlowOn')} hint={t('settings.llmSlowOnHint')}>
            <Switch
              value={llmCfg.slowPromptEnabled}
              onValueChange={on => { void setLlmConfig({ slowPromptEnabled: on }); }}
              trackColor={{ false: tokens.border, true: tokens.accent }}
              thumbColor={llmCfg.slowPromptEnabled ? '#fff' : tokens.textMuted}
            />
          </SettingRow>
          <SettingRow label={t('settings.llmSlowMs')}>
            <View style={styles.chips}>
              {LLM_SLOW_OPTIONS.map(ms => (
                <TouchableOpacity key={ms} onPress={() => { void setLlmConfig({ slowPromptMs: ms }); }}
                  style={[styles.chip, selectedChip(llmCfg.slowPromptMs === ms)]}>
                  <Text style={[styles.chipText, { ...chipText(llmCfg.slowPromptMs === ms), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>
                    {`${ms / 1000}s`}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
          {/* 6 个选项：row 模式会挤掉标题，改 column 独占一行 */}
          <SettingRow label={t('settings.llmTimeout')} column>
            <View style={styles.chips}>
              {LLM_TIMEOUT_OPTIONS.map(ms => (
                <TouchableOpacity key={ms} onPress={() => { void setLlmConfig({ llmTimeoutMs: ms }); }}
                  style={[styles.chip, selectedChip(llmCfg.llmTimeoutMs === ms)]}>
                  <Text style={[styles.chipText, { ...chipText(llmCfg.llmTimeoutMs === ms), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>
                    {`${ms / 1000}s`}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
          <SettingRow label={t('settings.llmErrorOn')} hint={t('settings.llmErrorOnHint')}>
            <Switch
              value={llmCfg.errorPromptEnabled}
              onValueChange={on => { void setLlmConfig({ errorPromptEnabled: on }); }}
              trackColor={{ false: tokens.border, true: tokens.accent }}
              thumbColor={llmCfg.errorPromptEnabled ? '#fff' : tokens.textMuted}
            />
          </SettingRow>
        </Group>

        {/* 语音合成设置 */}
        <Group {...groupProps(t('settings.groupTts'), false)}>
          <SettingRow label={t('settings.ttsPoolSize')} hint={t('settings.ttsPoolSizeHint')} column>
            <View style={styles.chips}>
              {TTS_POOL_OPTIONS.map(n => (
                <TouchableOpacity key={n} onPress={() => { void setTtsConfig({ poolSize: n }).catch(() => undefined); }}
                  style={[styles.chip, selectedChip(tts.poolSize === n)]}>
                  <Text style={[styles.chipText, { ...chipText(tts.poolSize === n), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>
                    {t('settings.ttsCount', { n: String(n) })}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
          <SettingRow label={t('settings.ttsTimeout')} hint={t('settings.ttsTimeoutHint')} column>
            <View style={styles.chips}>
              {TTS_TIMEOUT_OPTIONS.map(ms => (
                <TouchableOpacity key={ms} onPress={() => { void setTtsConfig({ acquireTimeoutMs: ms }).catch(() => undefined); }}
                  style={[styles.chip, selectedChip(tts.acquireTimeoutMs === ms)]}>
                  <Text style={[styles.chipText, { ...chipText(tts.acquireTimeoutMs === ms), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>
                    {`${ms / 1000}s`}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
          <SettingRow label={t('settings.ttsWaiters')} hint={t('settings.ttsWaitersHint')} column>
            <View style={styles.chips}>
              {TTS_WAITERS_OPTIONS.map(n => (
                <TouchableOpacity key={n} onPress={() => { void setTtsConfig({ maxWaiters: n }).catch(() => undefined); }}
                  style={[styles.chip, selectedChip(tts.maxWaiters === n)]}>
                  <Text style={[styles.chipText, { ...chipText(tts.maxWaiters === n), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>
                    {t('settings.ttsCount', { n: String(n) })}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
          <SettingRow label={t('settings.ttsIdle')} hint={t('settings.ttsIdleHint')} column>
            <View style={styles.chips}>
              {TTS_IDLE_OPTIONS.map(ms => (
                <TouchableOpacity key={ms} onPress={() => { void setTtsConfig({ idleCloseMs: ms }).catch(() => undefined); }}
                  style={[styles.chip, selectedChip(tts.idleCloseMs === ms)]}>
                  <Text style={[styles.chipText, { ...chipText(tts.idleCloseMs === ms), fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>
                    {`${ms / 1000}s`}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
          <SettingRow label={t('settings.promptTts')} hint={t('settings.promptTtsHint')}>
            <Switch
              value={promptTts.enabled}
              onValueChange={(v) => { void setPromptTtsConfig({ enabled: v }).catch(() => undefined); }}
              trackColor={{ false: tokens.border, true: tokens.accent }}
              thumbColor={promptTts.enabled ? '#fff' : tokens.textMuted}
            />
          </SettingRow>
        </Group>

        {/* 历史对话 */}
        <Group {...groupProps(t('settings.groupHistory'), false)}>
          <SettingRow label={t('settings.historyDays')} hint={t('settings.historyDaysHint')}>
            <View style={styles.chips}>
              {HISTORY_DAY_OPTIONS.map(d => (
                <TouchableOpacity key={d} onPress={() => { void setHistoryDays(d); }}
                  style={[styles.chip, selectedChip(historyDays === d)]}>
                  <Text style={[styles.chipText, chipText(historyDays === d), { fontSize: m.fontSm }]}>{d}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
          <SettingRow label={t('settings.clearHistory')}>
            <View style={styles.clearBtns}>
              {([
                { label: t('settings.clearAll'), days: 0 },
                { label: t('settings.clearWeek'), days: 7 },
                { label: t('settings.clearMonth'), days: 30 },
                { label: t('settings.clearBeforeDays'), days: historyDays },
              ] as const).map(btn => (
                <TouchableOpacity
                  key={btn.label}
                  onPress={() => {
                    Alert.alert(t('settings.clearHistory'), t('settings.clearConfirm'), [
                      { text: t('oauth.cancel'), style: 'cancel' },
                      { text: btn.label, style: 'destructive', onPress: () => { void sqlite.clearHistory(btn.days); } },
                    ]);
                  }}
                  style={styles.clearBtn}
                >
                  <Text style={styles.clearBtnText}>{btn.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </SettingRow>
        </Group>

        {/* 账号与安全 */}
        <Group {...groupProps(t('settings.groupAccount'), false)}>
          <View style={[styles.row, styles.rowColumn, { backgroundColor: tokens.cardBg, borderColor: tokens.cardBorder }]}>
            <Text style={[styles.rowLabel, { color: tokens.text, fontSize: fs(m.fontSm), fontWeight: tokens.fontWeight }]}>{t('settings.apiKey')}</Text>
            <Text style={{ color: tokens.textMuted, fontSize: fs(m.fontXs), marginTop: 2 }}>{t('settings.apiKeyHint')}</Text>
            <TextInput
              value={apiKeyDraft}
              onChangeText={setApiKeyDraft}
              onEndEditing={() => { void setApiKeyValue(apiKeyDraft).catch(() => undefined); }}
              placeholder={apiKey ? '••••••••' : t('settings.apiKey')}
              placeholderTextColor={tokens.textMuted}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.mcpInput, { color: tokens.text, borderColor: tokens.cardBorder, backgroundColor: tokens.bg }]}
            />
          </View>
          <SettingRow label={t('settings.clearAuth')} hint={t('settings.clearAuthHint')}>
            <TouchableOpacity
              onPress={() => {
                Alert.alert(t('settings.clearAuth'), t('settings.clearConfirm'), [
                  { text: t('oauth.cancel'), style: 'cancel' },
                  { text: t('settings.clearAuth'), style: 'destructive', onPress: () => {
                    clearMcpOAuthCache();
                    void clearOAuthAll('askdata');
                  } },
                ]);
              }}
              style={[styles.chip, { borderColor: '#ff6b6b' }]}
            >
              <Text style={[styles.chipText, { color: '#ff6b6b' }]}>{t('settings.clearAuth')}</Text>
            </TouchableOpacity>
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
          <View style={styles.actionRow}>
            <TouchableOpacity
              onPress={() => {
                Alert.alert(
                  t('settings.restartApp'),
                  t('settings.restartAppConfirm'),
                  [
                    { text: t('tool.openLinkCancel'), style: 'cancel' },
                    {
                      text: t('settings.restartApp'),
                      onPress: () => {
                        if (Platform.OS === 'ios') {
                          // iOS release 下 RCTTriggerReloadCommandListeners 不生效，提示手动重启
                          Alert.alert(t('settings.restartApp'), t('settings.resetRestart'));
                        } else {
                          RNRestart.restart();
                        }
                      },
                    },
                  ],
                );
              }}
              style={[styles.resetBtn, styles.actionBtn]}
            >
              <Text style={[styles.resetBtnText, { color: '#ff6b6b' }]}>{t('settings.restartApp')}</Text>
            </TouchableOpacity>
            <View style={styles.actionDivider} />
            <TouchableOpacity
              onPress={() => {
                Alert.alert(
                  t('settings.resetDefault'),
                  t('settings.resetConfirm'),
                  [
                    { text: t('tool.openLinkCancel'), style: 'cancel' },
                    {
                      text: t('settings.resetOk'),
                      style: 'destructive',
                      onPress: () => {
                        void resetAllSettings().then(() => {
                          Alert.alert(t('settings.resetDone'), t('settings.resetRestart'));
                        }).catch(() => undefined);
                      },
                    },
                  ],
                );
              }}
              style={[styles.resetBtn, styles.actionBtn]}
            >
              <Text style={[styles.resetBtnText, { color: '#ff6b6b' }]}>{t('settings.resetDefault')}</Text>
            </TouchableOpacity>
          </View>
        </Group>

        {/* 缓存管理 */}
        <Group {...groupProps(t('settings.groupCache'), false)}>
          <SettingRow label={t('settings.cachePrompt')} hint={t('settings.cachePromptHint')}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={styles.infoText}>{cacheSize('prompt')}</Text>
              <TouchableOpacity onPress={() => confirmClearCache('prompt')} style={[styles.chip, { borderColor: '#ff6b6b' }]}>
                <Text style={[styles.chipText, { color: '#ff6b6b' }]}>{t('settings.cacheClear')}</Text>
              </TouchableOpacity>
            </View>
          </SettingRow>
          <SettingRow label={t('settings.cacheTemp')} hint={t('settings.cacheTempHint')}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={styles.infoText}>{cacheSize('temp')}</Text>
              <TouchableOpacity onPress={() => confirmClearCache('temp')} style={[styles.chip, { borderColor: '#ff6b6b' }]}>
                <Text style={[styles.chipText, { color: '#ff6b6b' }]}>{t('settings.cacheClear')}</Text>
              </TouchableOpacity>
            </View>
          </SettingRow>
          <View style={styles.actionRow}>
            <TouchableOpacity onPress={() => confirmClearCache('all')} style={[styles.resetBtn, styles.actionBtn]}>
              <Text style={[styles.resetBtnText, { color: '#ff6b6b' }]}>{t('settings.cacheClearAll')}</Text>
            </TouchableOpacity>
          </View>
        </Group>

        {/* 应用信息 */}
        <Group {...groupProps(t('settings.appInfo'), false)}>
          <SettingRow label={t('settings.appName')}>
            <Text style={styles.infoText}>
              {(appConfig as { environments?: Record<string, { displayName?: string }> }).environments?.[APP_ENV]?.displayName ?? appConfig.displayName}
            </Text>
          </SettingRow>
          <SettingRow label={t('settings.envLabel')}>
            <Text style={styles.infoText}>
              {t(APP_ENV === 'dev' ? 'settings.envDev' : APP_ENV === 'test' ? 'settings.envTest' : 'settings.envPro')} ({APP_ENV})
            </Text>
          </SettingRow>
          <SettingRow label={t('settings.versionLabel')}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Text style={styles.infoText}>{APP_VERSION}</Text>
              {newVersionTag ? <Text style={styles.newVersionText}>{t('settings.newVersion')} {newVersionTag}</Text> : null}
              {!newVersionTag && versionCheckResult === 'current' ? <Text style={styles.infoText}>{t('settings.versionCurrent')}</Text> : null}
              {!newVersionTag && versionCheckResult === 'empty' ? <Text style={styles.infoText}>{t('settings.changelogEmpty')}</Text> : null}
              {versionCheckResult === 'fail' ? <Text style={styles.newVersionText}>{t('settings.changelogFail')}</Text> : null}
              <TouchableOpacity onPress={checkLatestVersion} disabled={checkingVersion} style={[styles.chip, selectedChip(false), { paddingVertical: 4, paddingHorizontal: 8 }]}>
                <Text style={[styles.chipText, chipText(false)]}>{checkingVersion ? t('settings.checkingVersion') : t('settings.checkVersion')}</Text>
              </TouchableOpacity>
            </View>
          </SettingRow>
          <SettingRow label={t('settings.changelog')}>
            <TouchableOpacity onPress={() => setChangelogOpen(true)} style={[styles.chip, selectedChip(false)]}>
              <Text style={[styles.chipText, chipText(false)]}>{t('settings.changelog')}</Text>
            </TouchableOpacity>
          </SettingRow>
        </Group>

      </ScrollView>
    </View>
    <Modal visible={previewing} transparent onRequestClose={() => setPreviewing(false)}>
      <TouchableOpacity style={styles.previewBackdrop} activeOpacity={1} onPress={() => setPreviewing(false)}>
        {bgImageSource ? <Image source={bgImageSource} style={styles.previewImage} resizeMode="contain" /> : null}
        <Text style={styles.previewClose}>✕</Text>
      </TouchableOpacity>
    </Modal>
    <ChangelogModal visible={changelogOpen} onClose={() => setChangelogOpen(false)} />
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
  resetBtn: { alignItems: 'center', paddingVertical: m.sm },
  resetBtnText: { fontSize: m.fontSm, fontWeight: '600' },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: m.sm },
  actionBtn: { flex: 1 },
  actionDivider: { width: 1, alignSelf: 'stretch', backgroundColor: 'rgba(255,255,255,0.15)', marginVertical: m.xs },
  rangeLabels: { flexDirection: 'row', justifyContent: 'space-between' },
  rangeLabel: { fontSize: 11 },
  chips: { flexDirection: 'row', gap: m.sm, flexWrap: 'wrap' },
  colorDotRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  colorDot: { width: 10, height: 10, borderRadius: 5, borderWidth: 1, borderColor: 'rgba(255,255,255,0.3)' },
  thumbRow: { flexDirection: 'row', alignItems: 'center', gap: m.sm, height: 34 },
  thumb: { width: 32, height: 32, borderRadius: m.radiusSm, borderWidth: m.hairline, borderColor: 'rgba(255,255,255,0.1)' },
  thumbClear: { width: 26, height: 26, borderRadius: 13, backgroundColor: 'rgba(220,53,69,0.9)', alignItems: 'center', justifyContent: 'center' },
  thumbClearText: { color: '#fff', fontSize: m.fontSm, fontWeight: '700' },
  previewBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.92)', justifyContent: 'center', alignItems: 'center' },
  previewImage: { width: '100%', height: '80%' },
  // 更新说明 / 应用信息
  changelogRoot: { flex: 1 },
  modalHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 24, paddingBottom: 12, borderBottomWidth: 1 },
  changelogBody: { flex: 1, paddingHorizontal: 16, paddingVertical: 12 },
  changelogText: { fontSize: 13, textAlign: 'center', padding: 20 },
  releaseCard: { padding: 12, borderRadius: 10, borderWidth: 1, marginBottom: 12 },
  releaseTitle: { fontSize: 14, fontWeight: '600' },
  releaseDate: { fontSize: 11, marginTop: 4 },
  releaseBody: { fontSize: 12, marginTop: 8, lineHeight: 18 },
  infoText: { color: '#9aa1bd', fontSize: 12 },
  downloadBtn: { marginTop: 10, paddingVertical: 6, paddingHorizontal: 12, borderRadius: 6, borderWidth: 1, alignSelf: 'flex-start' },
  downloadBtnText: { fontSize: 12, fontWeight: '600' },
  newVersionText: { color: '#ff6b6b', fontSize: 11, fontWeight: '600' },
  previewClose: { position: 'absolute', top: 50, right: 20, color: '#fff', fontSize: m.fontLg },
  clearBtns: { flexDirection: 'row', flexWrap: 'nowrap', gap: 3, alignItems: 'center' },
  clearBtn: { paddingVertical: 3, paddingHorizontal: 5, borderRadius: 5, borderWidth: 1, borderColor: '#ff6b6b' },
  clearBtnText: { color: '#ff6b6b', fontSize: 9 },
  chip: { paddingVertical: m.sm - m.xs, paddingHorizontal: m.md + m.xs, borderRadius: m.radiusPill, borderWidth: m.hairline },
  chipText: { fontSize: m.fontSm },
  mcpInput: { borderWidth: m.hairline, borderRadius: m.radiusSm, paddingVertical: m.sm, paddingHorizontal: m.md, fontSize: fs(m.fontSm), marginTop: 6 },
  mcpInitBtn: { marginTop: 10, paddingVertical: m.sm + 2, borderRadius: m.radiusSm, alignItems: 'center', justifyContent: 'center' },
  mcpInitBtnText: { color: '#fff', fontSize: fs(m.fontMd), fontWeight: '600', letterSpacing: 1 },
  settingBlock: { gap: m.sm },
  blockLabel: { fontSize: m.fontSm },
  swatches: { flexDirection: 'row', gap: m.sm },
  swatch: { flex: 1, minWidth: 0, height: m.touch, borderRadius: m.radiusSm, borderWidth: m.borderWidth, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  swatchGrad: { position: 'absolute', top: 0, left: 0, right: 0, height: m.lg + m.xs, opacity: 0.7 },
  swatchBadge: { position: 'absolute', top: m.xs, right: m.xs, width: m.iconSm, height: m.iconSm, borderRadius: m.iconSm / 2, alignItems: 'center', justifyContent: 'center' },
  swatchDot: { width: m.iconSm, height: m.iconSm, borderRadius: m.iconSm / 2 },
  swatchLabel: { fontSize: m.fontSm, fontWeight: '600' },
  swatchCheck: { fontSize: m.fontXs - 2, fontWeight: '700', color: '#fff' },
});
