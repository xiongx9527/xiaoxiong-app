/**
 * 示例应用：本地 KWS 唤醒 → ASR → LLM → TTS 播报 → 打断 的完整闭环演示。
 * 深色主题 + 中央灵犀 + 对话卡片，复刻现有 uni_app 首页效果；支持国际化与主题设置。
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, Image, Modal, PermissionsAndroid, Platform, ScrollView, StatusBar, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { WebView } from 'react-native-webview';
import { LinearGradient } from 'expo-linear-gradient';
import { buildVoiceSession } from './src/core/factory';
import { hintFor, initLocale, onLocaleChange, t, getLocale } from './src/core/i18n';
import { installPlayers, stopPlayback } from './src/core/audio/playerSetup';
import { warmSkillCache } from './src/core/ai/RnAiHandler';
import { initOAuthLinkListener } from './src/core/auth/oauthFlow';
import { restoreMcpOAuthToken } from './src/core/tools/mcpTool';
import { DataDetailPage } from './src/ui/DataDetailPage';
import { DataPeekBall } from './src/ui/DataPeekBall';
import { startMic, stopMic, getMicStats } from './src/core/audio/micStream';
import { getKwsStats } from './src/core/voice/adapters/sherpaKws';
import { getVadStats, getVadDebug } from './src/core/voice/adapters/vad';
import { isAudioPlaying } from './src/core/audio/sootheSounds';
import { getTtsConnState } from './src/core/voice/adapters/streamingTts';
import { getLastSpokenText } from './src/core/session/VoiceSession';
import { getStreamingAsrDiag } from './src/core/voice/adapters/streamingAsr';
import { mcpDebug, oauthDebug } from './src/core/tools/mcpTool';
import { remoteSkillDebug } from './src/core/tools/remoteSkill';
import { loadWakeConfig } from './src/core/session/wakeConfig';
import { loadFontConfig, fs, useFontScale } from './src/core/fontConfig';
import { m } from './src/ui/metrics';
import { loadDebug, useDebug } from './src/core/debugConfig';
import { loadThink } from './src/core/thinkConfig';
import { loadBargeInConfig } from './src/core/bargeInConfig';
import { loadAutoExitConfig } from './src/core/autoExitConfig';
import { loadLlmConfig } from './src/core/llmConfig';
import { loadMcpConfig } from './src/core/mcpConfig';
import { loadApiKeyConfig } from './src/core/apiKeyConfig';
import { configureAudioSession } from './src/core/audio/audioSession';
import { startNetworkMonitor, stopNetworkMonitor, onNetworkChange, getNetworkQuality, getNetworkInfo, type NetworkQuality } from './src/core/networkMonitor';
import { loadVoices } from './src/core/voiceConfig';
import { loadVadConfig } from './src/core/vadConfig';
import { loadTtsConfig } from './src/core/ttsConfig';
import { loadPromptTtsConfig } from './src/core/promptTtsConfig';
import { loadBgConfig, useBgMode, useBgImage, glowOpacity } from './src/core/bgConfig';
import { sqlite } from './src/core/storage/sqliteBridge';
import { loadHistoryConfig } from './src/core/historyConfig';
import { initTheme, useTheme } from './src/ui/theme';
import { VoiceOrb } from './src/ui/VoiceOrb';
import { ChatCards } from './src/ui/ChatCards';
import { SettingsSheet } from './src/ui/SettingsSheet';
import { HistoryDrawer } from './src/ui/HistoryDrawer';
import type { VoiceEvent, DataReportPayload, DataListPayload } from './src/core/voice/types';

/** Android 麦克风是危险权限：依赖库只在 Manifest 声明，必须运行时请求，否则 KWS 没有音频输入、喊「你好小熊」没反应 */
async function ensureMicPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  try {
    const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO, {
      title: t('micPermission.title'),
      message: t('micPermission.message'),
      buttonNeutral: t('micPermission.later'),
      buttonNegative: t('micPermission.deny'),
      buttonPositive: t('micPermission.allow'),
    });
    return granted === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

/** 事件类型 → 界面阶段（speaking 已合并进 answering，播报进度由 ttsStatus 表达） */
function phaseFromEvent(type: VoiceEvent['type']): string {
  if (type === 'ttsEnd' || type === 'bargeIn' || type === 'ready') return 'idle';
  if (type === 'answerDone') return 'done';
  if (type === 'llmStart') return 'thinking';
  if (type === 'llmDelta' || type === 'ttsStart') return 'answering';
  return type;
}

/** 调试：记录右上角播报状态每次变化及其触发事件 */
function logTtsStatus(from: string, to: string, event: string): void {
  console.log(`[TTS-STATUS] ${from || '(空)'} → ${to || '(空)'} via ${event}`);
}

function App() {
  const built = useRef<ReturnType<typeof buildVoiceSession> | null>(null);
  const [phase, setPhase] = useState('preparing');
  const [networkQuality, setNetworkQuality] = useState<NetworkQuality>(getNetworkQuality());
  const [networkBannerDismissed, setNetworkBannerDismissed] = useState(false); // 用户手动关闭了网络异常提示
  // answering 由 phase === 'answering' 表达（单一事实源），播报进度由 ttsStatus 子状态表达
  const [speaking, setSpeaking] = useState(false);
  // 播报状态（小熊框右上角）：preparing/speaking/done/failed，''=无
  const [ttsStatus, setTtsStatus] = useState('');
  const [recognizing, setRecognizing] = useState(false); // listening 期间是否正在识别
  const [asrDraft, setAsrDraft] = useState(''); // 流式 ASR 草稿：边说边显示
  const asrFinalizedRef = useRef(false); // 已定稿：忽略后续迟到的 partial，避免定稿文字被 partial 覆盖闪动
  const draftClearedRef = useRef(false); // 本轮识别草稿是否已被 LLM 吐字清掉（吐字前不清除识别文字）
  const [bargeInDraft, setBargeInDraft] = useState(''); // 播报期间插话识别文字
  const bargeInTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [events, setEvents] = useState<VoiceEvent[]>([]);
  // 数据报表：skill 驱动的系统工具 show_data_report 触发，渲染在光球下方
  // 追问列表（followUps）随报表一起显示，有数据才显示
  const [dataReport, setDataReport] = useState<DataReportPayload | null>(null);
  // 数据列表：skill 驱动的系统工具 show_data_list 触发（好价等侧边列表，title 由 skill 动态传入）
  const [dataList, setDataList] = useState<DataListPayload | null>(null);
  // 数据到达后先显示小圆球，点击才展开报表/列表弹框
  const [dataPanelOpen, setDataPanelOpen] = useState(false);
  // 小圆球 90s 无操作自动关闭，剩余秒数可见；倒计时始终在走，打开详情页也不暂停。
  // 用「绝对到期时间 + 数据引用」避免竞态：旧倒计时归零与新数据到达同一刻时，
  // 既不误清新数据、也能让新数据重新开始倒计时。
  const DATA_PEEK_SECONDS = 90;
  const [dataPeekRemaining, setDataPeekRemaining] = useState(DATA_PEEK_SECONDS);
  const dataPeekTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const peekDeadline = useRef(0);
  const peekSource = useRef<{ report: DataReportPayload | null; list: DataListPayload | null }>({ report: null, list: null });
  const clearDataPeekTimer = () => {
    if (dataPeekTimer.current) { clearInterval(dataPeekTimer.current); dataPeekTimer.current = null; }
  };
  useEffect(() => {
    const prev = peekSource.current;
    const isCurrent = (dataReport || dataList)
      && dataReport === prev.report && dataList === prev.list;
    // 同一份数据（如倒计时归零被清空后又设回）不重启；新数据才重置到期时间
    const isNew = !!((dataReport || dataList)
      && (dataReport !== prev.report || dataList !== prev.list));
    peekSource.current = { report: dataReport, list: dataList };

    if (!dataReport && !dataList) {
      clearDataPeekTimer();
      setDataPeekRemaining(DATA_PEEK_SECONDS);
      console.log('[PEEK] 数据清空，倒计时复位90s');
      return;
    }
    const expired = peekDeadline.current <= Date.now();
    if (isNew || expired) {
      peekDeadline.current = Date.now() + DATA_PEEK_SECONDS * 1000;
      setDataPeekRemaining(DATA_PEEK_SECONDS);
      console.log('[PEEK] 新数据到达，重置倒计时90s',
        'newReport=', !!dataReport && dataReport !== prev.report,
        'newList=', !!dataList && dataList !== prev.list,
        'expired=', expired);
    } else if (isCurrent) {
      // 数据未变，沿用原到期时间（保证详情页开关不重置倒计时）
      setDataPeekRemaining(Math.max(0, Math.ceil((peekDeadline.current - Date.now()) / 1000)));
    }

    clearDataPeekTimer();
    dataPeekTimer.current = setInterval(() => {
      const left = Math.max(0, Math.ceil((peekDeadline.current - Date.now()) / 1000));
      // 只在还有剩余时更新显示；归零时绝不 setDataPeekRemaining(0)，
      // 否则若新数据已把剩余重置为 90，这个 0 会晚到覆盖它 → 新圆球显示却不倒计时。
      if (left > 0) setDataPeekRemaining(left);
      else {
        clearDataPeekTimer();
        // 只清「当前正在计时的这份」：引用比对避免误清同一刻到达的新数据。
        // 清掉后 effect 走空数据分支，会把剩余重置为 90s 备用。
        const src = peekSource.current;
        const currentData = !!(dataReport || dataList);
        console.log('[PEEK] 倒计时归零，尝试清理当前数据',
          'hadReport=', !!src.report, 'hadList=', !!src.list, 'currentData=', currentData);
        setDataReport(cur => (src.report && cur === src.report ? null : cur));
        setDataList(cur => (src.list && cur === src.list ? null : cur));
        setDataPanelOpen(false);
      }
    }, 250);
    return clearDataPeekTimer;
  }, [dataReport, dataList]);
  const { width: winWidth } = useWindowDimensions();
  const [historyTick, setHistoryTick] = useState(0); // 一轮完成 → +1，通知历史侧栏刷新当前会话
  const [linkUrl, setLinkUrl] = useState<string | null>(null); // 系统工具 open_link：用户确认后打开的 WebView 链接
  // 定稿队列：ASR 识别定稿 → 入队 → 「我说」框依次显示 → 播报完成后出队（为插话排队打基础）
  const [finalizedQueue, setFinalizedQueue] = useState<Array<{ id: string; text: string }>>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false); // 右上角「+」展开菜单
  const [historyModalOpen, setHistoryModalOpen] = useState(false); // 历史对话弹框（由「+」打开）
  const [historyAllSessions, setHistoryAllSessions] = useState(true); // 历史弹框是否「所有会话」模式
  const [historyHideTabs, setHistoryHideTabs] = useState(false); // 设置页入口隐藏 tab，只显示所有会话
  const lastTapRef = useRef(0); // 防快速点击
  const ttsFailedRef = useRef(false); // 本轮 TTS 是否已失败（防止迟到 ttsEnd 把 failed 覆盖成 done）
  const [diag, setDiag] = useState(t('debug.initializing'));
  const [asrDown, setAsrDown] = useState(false);
  const [partialActive, setPartialActive] = useState(false); // 正在滚动识别文字：图标跟文字同帧
  const [orbStage, setOrbStage] = useState(''); // 调试：光球实际渲染的阶段
  const debug = useDebug();
  // 录音诊断严格只在 debug 模式开启：非 debug 时 pushFeedChunk/finish 全是 no-op，不影响性能
  useFontScale(); // 字号变化时重渲染
  const [, forceRender] = useState(0);
  const { tokens: c } = useTheme();
  const bgMode = useBgMode();
  const bgImage = useBgImage();
  // 稳定背景 Image source：避免 App 频繁重渲染时 RN 重新加载大图
  const bgImageSource = useMemo(() => (bgImage ? { uri: bgImage } : undefined), [bgImage]);

  // 调试：定时刷新麦克风/KWS 统计
  useEffect(() => {
    if (!debug) return;
    const diagTimer = setInterval(() => {
      const jsErr = (globalThis as { __LAST_JS_ERROR__?: string }).__LAST_JS_ERROR__;
      if (jsErr) {
        setDiag(`ERR:${jsErr.slice(0, 160)}`);
        return;
      }
      const mic = getMicStats();
      const kws = getKwsStats();
      const vad = getVadStats();
      const vd = getVadDebug();
      const net = getNetworkInfo();
      const idle = built.current?.session.getIdleDebug();
      const stillS = idle ? Math.ceil(idle.toStillThereMs / 1000) : 0;
      const exitS = idle ? Math.ceil(idle.toExitMs / 1000) : 0;
      const asr = built.current?.session.getAsrState() ?? 'collecting';
      const asrConn = built.current?.session.getAsrReady() ?? false;
      setAsrDown(built.current?.session.isAsrServiceDown() ?? false);
      const flow = built.current?.session.getFlowDebug();
      const ad = built.current?.session.getAsrDiag();
      const raws = getStreamingAsrDiag().join(' ');
      const pending = built.current?.session.getPendingCount() ?? 0;
      const kwsAge = kws.lastDetectAt ? Math.round((Date.now() - kws.lastDetectAt) / 1000) : -1;
      setDiag([
        `PHASE:${phase}`,
        `mic:${mic.chunks} kws:${kws.calls}/${kws.detects} last:${kwsAge}s`,
        `vad:${vad.maxRms}/${vad.voiced}/${vad.submitted} drop:${vad.droppedShort} buf:${vd.bufferFrames} sil:${vd.silenceMs}`,
        `conn asr:${asrConn ? 'ON' : 'OFF'}${asrDown ? '(DOWN)' : ''} tts:${getTtsConnState()}`,
        `flow:${flow?.phase} ans:${flow?.answeringActive ? 'Y' : 'N'} asr:${asr}`,
        `ASR seg:${ad?.segLen ?? 0} fed:${ad?.fed ?? 0} fin:${ad?.finishes ?? 0}`,
        `ws:[${ad?.ws ?? ''}]`,
        `raw:${raws}`,
        `idle:stage${idle?.stage ?? 0} ${t('debug.stillThere', { n: `${stillS}s` })} ${t('debug.idleExit', { n: `${exitS}s` })} can:${idle?.canPrompt ? 'Y' : 'N'}${idle?.block ? ' blk:' + idle.block : ''}`,
        `MCP:${mcpDebug.cfg}/${mcpDebug.phase} tools${mcpDebug.count} res${mcpDebug.resources} cli${mcpDebug.clients}${mcpDebug.sessionId ? ' sid:' + mcpDebug.sessionId.slice(0, 8) : ''}${mcpDebug.lastError ? ' err:' + mcpDebug.lastError : ''}`,
        `OAUTH:${oauthDebug.log || '(无)'}`,
        `OAUTH-state:${oauthDebug.tokenState || '(无)'}`,
        `SKILL:${remoteSkillDebug.count}${remoteSkillDebug.source ? '(' + remoteSkillDebug.source + ')' : ''} [${remoteSkillDebug.names}]${remoteSkillDebug.error ? ' err:' + remoteSkillDebug.error : ''}`,
        `SKILL-match:${remoteSkillDebug.lastMatch || '(未问)'}`,
        `TTS:${getLastSpokenText().slice(0, 80)}`,
      ].join('\n'));
    }, 1000); // debug 面板刷新降到 1 秒，省电（仅 debug 开启时运行）
    return () => clearInterval(diagTimer);
  }, [debug, orbStage, partialActive, asrDraft.length, phase]);

  // 后台网络检测（不影响业务）：断网时顶部提示，恢复自动清除
  useEffect(() => {
    const off = onNetworkChange(setNetworkQuality);
    startNetworkMonitor();
    return () => { off(); stopNetworkMonitor(); };
  }, []);

  // 网络恢复（强/中）后重置「已关闭」标记，下次变弱/断网仍能重新提示
  useEffect(() => {
    if (networkQuality === 'strong' || networkQuality === 'medium') setNetworkBannerDismissed(false);
  }, [networkQuality]);

  useEffect(() => {
    let disposed = false;
    let instance: ReturnType<typeof buildVoiceSession> | null = null;
    installPlayers(); // 真机播放器注入（expo-audio + expo-speech）
    warmSkillCache(); // 远程 skill 后台预热（fire-and-forget，不阻塞启动/对话）
    void restoreMcpOAuthToken(); // 恢复用户 OAuth token（若有），MCP 请求自动带上
    const offOAuth = initOAuthLinkListener(); // OAuth 授权回调监听（xiaoxiongapp://oauth/callback）
    void loadWakeConfig().catch(() => undefined); // 加载页面可配的唤醒超时
    void loadFontConfig().catch(() => undefined); // 加载页面可配的字体大小
    void loadBgConfig().catch(() => undefined); // 加载页面可配的背景
    void loadHistoryConfig().catch(() => undefined); // 加载历史对话显示开关
    void loadDebug().catch(() => undefined); // 加载调试模式
    void loadThink().catch(() => undefined); // 加载深度思考开关
    void loadBargeInConfig().catch(() => undefined); // 加载插话开关
    void loadAutoExitConfig().catch(() => undefined); // 加载自动退下开关
    void loadLlmConfig().catch(() => undefined); // 加载 LLM 提示配置
    void loadMcpConfig().catch(() => undefined); // 加载 MCP 端点配置
    void loadApiKeyConfig().catch(() => undefined); // 加载 API Key 覆盖值
    void loadVoices().catch(() => undefined); // 加载系统 TTS 音色
    void loadVadConfig().catch(() => undefined); // 加载 VAD 配置
    void loadTtsConfig().catch(() => undefined); // 加载 TTS 连接池配置
    void loadPromptTtsConfig().catch(() => undefined); // 加载提示音 TTS 开关
    // 从后台（如 OAuth 跳浏览器）回前台：只重新激活音频会话。
    // 不要在这里 interrupt()——会 abort 正在进行的 LLM 请求（AbortError → 想不出来）。
    // KWS 一直在听，识别链路靠自身门控恢复，无需强制打断会话。
    const offAppState = AppState.addEventListener('change', state => {
      if (state !== 'active') return;
      void configureAudioSession({ category: 'playAndRecord', activate: true }).catch(() => undefined);
    });
    const off = onLocaleChange(() => {
      forceRender(n => n + 1);
    });

    // 先同步创建会话（避免偏好加载阻塞导致唤醒不可用），locale 随后同步
    instance = buildVoiceSession();
    built.current = instance;
    // 开关已开：启动后预热提示音缓存，让唤醒音也能零延迟走 TTS（幂等，加载失败忽略）
    void loadPromptTtsConfig()
      .then(() => { built.current?.session.prewarmPrompts(); })
      .catch(() => undefined);
    instance.session.onEvent(e => {
      // 只有这些事件代表阶段变化；llmDelta/error 等只是辅助信息，不应覆盖 phase
      const PHASE_EVENTS = ['preparing', 'failed', 'ready', 'wake', 'listening', 'thinking', 'llmStart', 'llmDelta', 'ttsStart', 'ttsEnd', 'answerDone', 'bargeIn'];
      if (PHASE_EVENTS.includes(e.type)) {
        setPhase(phaseFromEvent(e.type));
      }
      if (e.type === 'dataReport') {
        const p = (e.metadata as { payload?: DataReportPayload } | undefined)?.payload ?? null;
        setDataReport(p);
        setDataList(null); // 互斥：打开报表关掉数据列表
        setDataPanelOpen(false); // 新数据到达：先收起弹框，只露小圆球
      }
      if (e.type === 'dataList') {
        const p = (e.metadata as { payload?: DataListPayload } | undefined)?.payload ?? null;
        setDataList(p);
        setDataReport(null); // 互斥：打开数据列表关掉报表
        setDataPanelOpen(false);
      }
      if (e.type === 'openLink') {
        const url = (e.metadata as { url?: string } | undefined)?.url;
        if (url) setLinkUrl(url);
      }
      if (e.type === 'llmDone') { ttsFailedRef.current = false; setTtsStatus(prev => { logTtsStatus(prev, 'preparing', 'llmDone'); return 'preparing'; }); } // 新一轮重置失败标记
      if (e.type === 'ttsStart') { setSpeaking(true); setTtsStatus(prev => { logTtsStatus(prev, 'speaking', 'ttsStart'); return 'speaking'; }); }
      if (e.type === 'ttsEnd') {
        setSpeaking(false);
        if (!ttsFailedRef.current) setTtsStatus(prev => { logTtsStatus(prev, 'done', 'ttsEnd'); return 'done'; }); // 已失败则不被迟到的 ttsEnd 覆盖
        else console.log('[TTS-STATUS] ttsEnd 被忽略（本轮已 failed）');
      }
      // TTS 阶段错误 → 播报失败
      if (e.type === 'error' && (e.metadata as { phase?: string } | undefined)?.phase === 'tts') {
        ttsFailedRef.current = true; setTtsStatus(prev => { logTtsStatus(prev, 'failed', 'error:tts'); return 'failed'; }); setSpeaking(false);
      }
      if (e.type === 'bargeIn' || e.type === 'ready') { ttsFailedRef.current = false; setSpeaking(false); setTtsStatus(prev => { logTtsStatus(prev, '', e.type); return ''; }); }
      if (e.type === 'preparing') setTtsStatus(prev => { logTtsStatus(prev, '', 'preparing'); return ''; });
      // 开口只切识别态，不清识别文字：LLM 吐字前必须一直显示用户说的话。
      // 新文字由 asrFinal 覆盖队列；真正重置在 wake（新唤醒）时才做。
      if (e.type === 'speechStart') { setRecognizing(true); }
      // 回答/播报结束也要清识别中：播报期插话/回声残留的 recognizing 不能带到下一轮
      // listening（唤醒/回听态）也要清：播「我在」后是采集中，不能残留上一轮的识别中
      if (e.type === 'asrFinal' || e.type === 'error' || e.type === 'bargeIn' || e.type === 'ttsEnd' || e.type === 'answerDone' || e.type === 'listening' || e.type === 'llmStart' || e.type === 'llmDelta' || e.type === 'ttsStart') { setRecognizing(false); setPartialActive(false); }
      // 一轮完成（成功/失败都经 answerDone）→ 通知历史侧栏刷新当前会话
      if (e.type === 'answerDone') setHistoryTick(v => v + 1);
      // 识别子状态即时同步（事件驱动，不等 500ms 轮询），图标/文字同步显示
      if (e.type === 'asrStateChange') {
        // 识别中：即使 speechStart 没到（短句），也保证光球进识别态
        if (e.text === 'recognizing') setRecognizing(true);
      }
      // 播报期间插话：独立显示，2.5s 后清空
      if (e.type === 'bargeInText') {
        if (bargeInTimer.current) clearTimeout(bargeInTimer.current);
        setBargeInDraft(e.text ?? '');
        bargeInTimer.current = setTimeout(() => setBargeInDraft(''), 2500);
      }
      if (e.type === 'ttsEnd' || e.type === 'bargeIn' || e.type === 'error') {
        if (bargeInTimer.current) clearTimeout(bargeInTimer.current);
        setBargeInDraft('');
      }
      // 流式草稿：partial 到达即显示。服务端在 finish 后才回 partial，与 asrFinal 几乎同时，
      // 因此定稿后延迟清空，让识别文字至少停留 1.2s 让用户看见，再交给「我说」框。
      if (e.type === 'asrPartial') {
        // 定稿后服务端可能还回一条迟到的 partial（rolling 全量），内容比 final 短/不同，
        // 覆盖上去会让定稿文字闪动——定稿后直接忽略，直到下一轮 wake/listening 重置。
        if (asrFinalizedRef.current) return;
        // 播报/思考期间 VAD 把播报声当语音喂给 ASR，回传的 partial 是播报声的文字，
        // 覆盖上去会把正在播报的回答文字盖掉（看起来「文字没了」）——这些阶段忽略 asrPartial。
        const curPhase = built.current?.session.currentPhase;
        if (curPhase === 'answering' || curPhase === 'thinking') return;
        if (draftTimer.current) clearTimeout(draftTimer.current);
        // 文字出现的同时切「识别中」图标：同一事件内 setState，同一帧渲染，图标和文字绝不脱节
        // 单字草稿（如 ASR 把静音识别成「嗯。」）闪现很烦人：去标点后至少 2 字符才显示
        const draft = (e.text ?? '').trim();
        const clean = draft.replace(/[\s，,。！？!?、；;：:.,~～…\-—]/g, '');
        if ([...clean].length < 2) return;
        setPartialActive(true);
        setRecognizing(true);
        setAsrDraft(draft);
      }
      if (e.type === 'bargeIn' || e.type === 'error' || e.type === 'ready') {
        // 已定稿的文字不能被这些辅助事件清掉（否则 LLM 吐字前识别文字就消失了）；
        // 只有未定稿的草稿才在这些事件里清。
        if (!asrFinalizedRef.current) {
          if (draftTimer.current) clearTimeout(draftTimer.current);
          setAsrDraft('');
        }
      }
      // 定稿入队；播报完成出队（队列依次显示，后续可扩展插话优先级）
      // 新唤醒才清空「我说」框，回默认提示；播报结束保留上一轮内容
      if (e.type === 'wake') { setFinalizedQueue([]); asrFinalizedRef.current = false; draftClearedRef.current = false; }
      // 新一轮听态（播报完回听 / 唤醒后开听）：清掉上一轮的识别文字，
      // 否则 phase 回 listening 时显示逻辑会把旧 asrDraft/队列重新亮出来。
      if (e.type === 'listening') {
        asrFinalizedRef.current = false;
        draftClearedRef.current = false;
        setAsrDraft('');
        setFinalizedQueue([]);
      }
      if (e.type === 'asrFinal') {
        const text = (e.text ?? '').trim();
        if (text) {
          asrFinalizedRef.current = true; // 冻结：忽略之后迟到的 partial，避免闪动
          setFinalizedQueue([{ id: e.sessionId + '-' + e.timestamp, text }]);
          setAsrDraft(text); // 定稿文字保留显示，直到 LLM 吐字
        }
      }
      // LLM 真正吐出第一个字时才清识别草稿：吐字前一直显示用户说的话（不删）。
      // llmStart 不清——此时 LLM 还没吐字，清了会出现「识别文字消失但回答没来」的空窗。
      if (e.type === 'llmDelta' && !draftClearedRef.current) {
        draftClearedRef.current = true;
        if (draftTimer.current) clearTimeout(draftTimer.current);
        setAsrDraft('');
      }
      // 新唤醒（wake）才清空历史事件：打断（bargeIn）时保持正在播报的文字，不清；
      // 退下后文字会留到下次唤醒才清，避免"没播报完文字就没了"。
      if (e.type === 'wake') { setEvents([]); return; }
      // 窗口放大到 200：一轮带工具调用的天气回答会产生很多事件（多组 llmStart/llmDelta/
      // llmDone/ttsStart），30 条会把开头的 llmDelta 挤出去 → reply 重算时文字丢失。
      if (e.type !== 'asrPartial') setEvents(prev => [...prev, e].slice(-200));
    });

    void Promise.all([initLocale(), initTheme()]).then(() => {
      if (disposed) return;
      forceRender(n => n + 1);

      // KWS 模型加载不依赖 mic 权限，先启动，避免权限弹框拖慢唤醒
      void instance.session.start().then(() => setDiag(`session✓ mic✓ kws✓`)).catch(err => {
        setDiag(`kws✗ ${(err as Error).message}`);
        setEvents(prev => [...prev, {
          type: 'error', sessionId: instance!.session.id,
          timestamp: Date.now(), error: err as Error,
        }]);
      });

      // 麦克风是危险权限：必须先拿到授权，否则 KWS 没有音频输入、唤醒无反应
      void ensureMicPermission().then(granted => {
        if (disposed) return;
        if (!granted) {
          setDiag('mic✗ 未授权');
          setEvents(prev => [...prev, {
            type: 'error', sessionId: instance!.session.id,
            timestamp: Date.now(), error: new Error(t('error.micStart')),
          }]);
          return;
        }
        // 麦克风实时采集：16kHz 单声道 PCM 喂给 KWS/VAD（你好小熊唤醒）
        void startMic((pcm) => instance?.session.feedAudio(pcm)).then(ok => {
          if (!ok) setEvents(prev => [...prev, {
            type: 'error', sessionId: instance!.session.id,
            timestamp: Date.now(), error: new Error(t('error.micStart')),
          }]);
        });
      });
    });

    return () => {
      disposed = true;
      off();
      offOAuth();
      offAppState.remove();
      if (instance) void instance.session.stop();
      stopMic();
      void stopPlayback();
    };
  }, []);

  const state = useMemo(() => {
    let transcript = '';
    let thinking = '';
    let thinkingDone = false;
    let reply = '';
    let replyDone = false;
    let awaitNewRound = false; // asrFinal 之后等待新一轮 llmStart：只有第一个 llmStart 才清 reply
    let inAnswer = false; // 是否正在播报（ttsStart→ttsEnd/answerDone），播报期间的 asrFinal 是播报尾音，不算新一轮
    for (const e of events) {
      // transcript 由 finalizedQueue 队首提供（见下方），此处不再从 events 取
      // 思考框只显示 LLM 思考链（reasoning_content），且只在回复出来前显示：
      // 新轮开始清空上一轮；llmDone/回复一出立即清空思考框
      // 对齐 app-product：正文（llmDelta）一出即 thinkingDone=true → 思考框隐藏
      if (e.type === 'ttsStart') inAnswer = true;
      if (e.type === 'ttsEnd' || e.type === 'answerDone') inAnswer = false;
      // 播报期间的 asrFinal 是播报声被识别成文字，不是用户新话，不能作为新一轮边界
      if (e.type === 'asrFinal' && (e.text ?? '').trim() && !inAnswer) { awaitNewRound = true; }
      if (e.type === 'llmStart') {
        thinking = ''; thinkingDone = false;
        // 只有「用户说了新话后的第一个 llmStart」才清 reply；播报中工具调用等误触发的
        // llmStart 不清，否则播报文字会被清掉。
        if (awaitNewRound) { reply = ''; replyDone = false; awaitNewRound = false; }
      }
      if (e.type === 'llmThinking') { thinking += e.text ?? ''; thinkingDone = false; }
      // 正文一流出：思考框隐藏，回复框立即显示正在生成的正文（无空窗、不重复）
      // LLM 回复统一去掉换行（含空行），底部 Text 单行显示不出现空行
      const cleanText = (t?: string) => (t ?? '').replace(/[\r\n]+/g, ' ');
      if (e.type === 'llmDelta') { thinkingDone = true; reply += cleanText(e.text); }
      if (e.type === 'llmDone') { thinkingDone = true; reply = cleanText(e.text) || reply; }
      if (e.type === 'ttsStart') { replyDone = true; reply = cleanText(e.text) || reply; }
    }
    // 「我说」框显示定稿队列队首
    const shown = finalizedQueue[0]?.text ?? transcript;
    return { transcript: shown, thinking, thinkingDone, reply, replyDone };
  }, [events, finalizedQueue]);

  // 调试：右上角兜底状态（ttsStatus 为空时）的判定依据，验证「生成中/完成」出现时点
  useEffect(() => {
    if (state.reply && !ttsStatus) {
      console.log(`[CARD] 兜底=${state.replyDone ? '完成' : '生成中'} replyLen=${state.reply.length} ttsStatus='' events=${events.length}`);
    }
  }, [state.reply, state.replyDone, ttsStatus, events.length]);

  // 追问统一入口（首页报表 / 历史详情共用）：确认后关页面并提交问题，避免页面挡住新一轮回答
  const confirmFollowUp = (question: string) => {
    Alert.alert(
      t('card.followUpConfirmTitle'),
      question,
      [
        { text: t('card.followUpCancel'), style: 'cancel' },
        {
          text: t('card.followUpOk'),
          onPress: () => {
            setDataReport(null); setDataList(null); setDataPanelOpen(false);
            setHistoryModalOpen(false); // 历史详情追问：关历史页
            void built.current?.session.submitQuestion(question);
          },
        },
      ],
    );
  };

  const handleOrb = () => {
    // 准备中/加载失败（KWS 模型未就绪）不响应点击
    const phaseNow = built.current?.session.currentPhase;
    if (phaseNow === 'preparing' || phaseNow === 'failed') return;
    // 防快速点击：1 秒内只响应一次
    const now = Date.now();
    if (now - lastTapRef.current < 1000) return;
    lastTapRef.current = now;
    // 兜底：session 未就绪时现场创建，确保点击一定能唤醒
    if (!built.current) {
      built.current = buildVoiceSession();
      built.current.session.onEvent(e => {
        const PHASE_EVENTS = ['preparing', 'failed', 'ready', 'wake', 'listening', 'thinking', 'llmStart', 'llmDelta', 'ttsStart', 'ttsEnd', 'answerDone', 'bargeIn'];
        if (PHASE_EVENTS.includes(e.type)) setPhase(phaseFromEvent(e.type));
        if (e.type === 'dataReport') {
          const p = (e.metadata as { payload?: DataReportPayload } | undefined)?.payload ?? null;
          setDataReport(p);
          setDataList(null);
          setDataPanelOpen(false);
          }
        if (e.type === 'dataList') {
          const p = (e.metadata as { payload?: DataListPayload } | undefined)?.payload ?? null;
          setDataList(p);
          setDataReport(null);
          setDataPanelOpen(false);
          }
        if (e.type === 'openLink') {
          const url = (e.metadata as { url?: string } | undefined)?.url;
          if (url) setLinkUrl(url);
          }
        if (e.type === 'llmDone') { ttsFailedRef.current = false; setTtsStatus(prev => { logTtsStatus(prev, 'preparing', 'llmDone'); return 'preparing'; }); }
        if (e.type === 'ttsStart') { setSpeaking(true); setTtsStatus(prev => { logTtsStatus(prev, 'speaking', 'ttsStart'); return 'speaking'; }); }
        if (e.type === 'ttsEnd') {
          setSpeaking(false);
          if (!ttsFailedRef.current) setTtsStatus(prev => { logTtsStatus(prev, 'done', 'ttsEnd'); return 'done'; });
          else console.log('[TTS-STATUS] ttsEnd 被忽略（本轮已 failed）');
        }
        if (e.type === 'error' && (e.metadata as { phase?: string } | undefined)?.phase === 'tts') {
          ttsFailedRef.current = true; setTtsStatus(prev => { logTtsStatus(prev, 'failed', 'error:tts'); return 'failed'; }); setSpeaking(false);
        }
        if (e.type === 'bargeIn' || e.type === 'ready') { ttsFailedRef.current = false; setSpeaking(false); setTtsStatus(prev => { logTtsStatus(prev, '', e.type); return ''; }); }
        if (e.type === 'preparing') setTtsStatus(prev => { logTtsStatus(prev, '', 'preparing'); return ''; });
        // 开口只切识别态，不清识别文字：LLM 吐字前必须一直显示用户说的话。
      // 新文字由 asrFinal 覆盖队列；真正重置在 wake（新唤醒）时才做。
      if (e.type === 'speechStart') { setRecognizing(true); }
        // 回答/播报结束也要清识别中：播报期插话/回声残留的 recognizing 不能带到下一轮
      // listening（唤醒/回听态）也要清：播「我在」后是采集中，不能残留上一轮的识别中
      if (e.type === 'asrFinal' || e.type === 'error' || e.type === 'bargeIn' || e.type === 'ttsEnd' || e.type === 'answerDone' || e.type === 'listening' || e.type === 'llmStart' || e.type === 'llmDelta' || e.type === 'ttsStart') { setRecognizing(false); setPartialActive(false); }
      // 一轮完成（成功/失败都经 answerDone）→ 通知历史侧栏刷新当前会话
      if (e.type === 'answerDone') setHistoryTick(v => v + 1);
      // 识别子状态即时同步（事件驱动，不等 500ms 轮询），图标/文字同步显示
      if (e.type === 'asrStateChange') {
        // 识别中：即使 speechStart 没到（短句），也保证光球进识别态
        if (e.text === 'recognizing') setRecognizing(true);
      }
        if (e.type === 'bargeInText') {
          if (bargeInTimer.current) clearTimeout(bargeInTimer.current);
          setBargeInDraft(e.text ?? '');
          bargeInTimer.current = setTimeout(() => setBargeInDraft(''), 2500);
        }
        if (e.type === 'ttsEnd' || e.type === 'bargeIn' || e.type === 'error') {
          if (bargeInTimer.current) clearTimeout(bargeInTimer.current);
          setBargeInDraft('');
        }
        if (e.type === 'asrPartial') {
          if (asrFinalizedRef.current) return;
          const curPhase = built.current?.session.currentPhase;
          if (curPhase === 'answering' || curPhase === 'thinking') return;
          if (draftTimer.current) clearTimeout(draftTimer.current);
          const draft = (e.text ?? '').trim();
          const clean = draft.replace(/[\s，,。！？!?、；;：:.,~～…\-—]/g, '');
          if ([...clean].length < 2) return;
          setPartialActive(true);
          setRecognizing(true);
          setAsrDraft(draft);
        }
        if (e.type === 'bargeIn' || e.type === 'error' || e.type === 'ready') {
          if (!asrFinalizedRef.current) {
            if (draftTimer.current) clearTimeout(draftTimer.current);
            setAsrDraft('');
          }
        }
        if (e.type === 'wake') { setFinalizedQueue([]); asrFinalizedRef.current = false; draftClearedRef.current = false; }
        if (e.type === 'listening') {
          asrFinalizedRef.current = false;
          draftClearedRef.current = false;
          setAsrDraft('');
          setFinalizedQueue([]);
        }
        if (e.type === 'asrFinal') {
          const text = (e.text ?? '').trim();
          if (text) {
            asrFinalizedRef.current = true;
            setFinalizedQueue([{ id: e.sessionId + '-' + e.timestamp, text }]);
            setAsrDraft(text);
          }
        }
        // LLM 吐出第一个字时才清草稿（吐字前识别文字保留）
        if (e.type === 'llmDelta' && !draftClearedRef.current) {
          draftClearedRef.current = true;
          if (draftTimer.current) clearTimeout(draftTimer.current);
          setAsrDraft('');
        }
        if (e.type === 'wake') { setEvents([]); return; }
        // 窗口放大到 200：一轮带工具调用的天气回答会产生很多事件（多组 llmStart/llmDelta/
      // llmDone/ttsStart），30 条会把开头的 llmDelta 挤出去 → reply 重算时文字丢失。
      if (e.type !== 'asrPartial') setEvents(prev => [...prev, e].slice(-200));
      });
      void startMic((pcm) => built.current?.session.feedAudio(pcm));
    }
    const session = built.current?.session;
    if (!session) return;
    // 用 session 实时 phase（闭包里的界面 state 可能是旧值）
    const cur = session.currentPhase;
    if (cur === 'idle') {
      void session.pushToTalk();
    } else {
      // 非待唤醒 → 立即同步界面回待唤醒（不依赖事件回调时序，避免迟到事件又改回去）
      setPhase('idle');
      setSpeaking(false);
      setTtsStatus(prev => { logTtsStatus(prev, '', 'handleOrb-interrupt'); return ''; });
      setRecognizing(false);
      setAsrDraft('');
      if (draftTimer.current) clearTimeout(draftTimer.current);
      if (bargeInTimer.current) clearTimeout(bargeInTimer.current);
      void session.interrupt();
    }
  };

  // 草稿区：播报期间插话 > 识别草稿 > 仅待唤醒时显示唤醒提示；其它阶段留空（状态由状态标签显示）
  // 草稿区：插话 > 识别文字 > 各阶段提示文字（任何状态都不留空）
  const stageHint = phase === 'idle' ? t('hint.idle')
    : phase === 'preparing' ? t('hint.preparing')
    : phase === 'failed' ? t('hint.failed')
    : phase === 'listening' ? t('hint.listening') // 听态统一「采集中」，不再分子状态
    : phase === 'thinking' ? t('hint.thinking')
    : phase === 'answering' ? (ttsStatus === 'speaking' ? t('hint.speaking') : t('hint.answering'))
    : phase === 'done' ? t('phase.done')
    : hintFor(phase, state.transcript);
  // 服务不可用时覆盖草稿区文字（状态上方只有一个文字区，不再另起一行）
  const hint = asrDown ? t('hint.asrServiceDown')
    : bargeInDraft ? t('hint.interimBargeIn', { text: bargeInDraft })
    : (asrDraft || stageHint);
  // 状态标签只显示主 phase（识别是子状态，不占主状态位）
  // 状态文字颜色按阶段区分，全部取自主题配置（不硬编码）
  const phaseColor = c.accent; // 所有阶段统一用主题主色，保持一致

  // 设置页是独立全屏页面：打开时不渲染主界面（避免两层叠加）
  if (settingsOpen) {
    return <SettingsSheet visible onClose={() => setSettingsOpen(false)} onOpenHistory={() => { setHistoryAllSessions(true); setHistoryHideTabs(true); setHistoryModalOpen(true); }} />;
  }

  // 网络提示：弱/连不上时显示；调试模式永远显示四级状态（强/中/弱/连不上）
  const netBannerVisible = debug || networkQuality === 'weak' || networkQuality === 'offline';
  const netBannerText = networkQuality === 'offline' ? t('hint.networkOffline')
    : networkQuality === 'weak' ? t('hint.networkWeak')
    : networkQuality === 'medium' ? t('hint.networkMedium') : t('hint.networkStrong');
  const netBannerColor = networkQuality === 'offline' ? c.error
    : networkQuality === 'weak' ? c.warning : c.online;

  const screen = (
    <>
      <StatusBar barStyle="light-content" />

      <View style={styles.header}>
        {/* 横幅居中占 70% 宽；右上角「+」在右侧，互不遮挡；调试模式无 × 保证始终可见 */}
        {netBannerVisible && (!networkBannerDismissed || debug) ? (
          <View style={[styles.networkBanner, { borderColor: c.border }]}>
            <Text style={{ flex: 1, color: netBannerColor, fontSize: 13, textAlign: 'center' }}>{netBannerText}</Text>
            {!debug ? (
              <TouchableOpacity
                onPress={() => setNetworkBannerDismissed(true)}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 0 }}
                accessibilityLabel={t('settings.close')}
              >
                <Text style={{ color: netBannerColor, fontSize: 18, lineHeight: 20 }}>×</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}
      </View>
      {/* 右上角「+」：点开展开「设置 / 历史对话」；设置按钮与历史按钮合并于此 */}
      <View style={styles.plusDock} pointerEvents="box-none">
        <TouchableOpacity
          style={[styles.plusBtn, { backgroundColor: c.gearBg, borderColor: c.border }]}
          onPress={() => setPlusMenuOpen(v => !v)}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          accessibilityLabel={t('home.plusMenu')}
        >
          <Text style={{ color: c.text, fontSize: 22, lineHeight: 24 }}>{plusMenuOpen ? '×' : '+'}</Text>
        </TouchableOpacity>
        {plusMenuOpen ? (
          <View style={[styles.plusMenu, { backgroundColor: c.orbCore, borderColor: c.border }]}>
            <TouchableOpacity
              style={styles.plusMenuItem}
              activeOpacity={0.7}
              onPress={() => { setPlusMenuOpen(false); setSettingsOpen(true); }}
            >
              <Text style={{ color: c.text, fontSize: 14 }}>⚙ {t('settings.title')}</Text>
            </TouchableOpacity>
            <View style={[styles.plusMenuDivider, { backgroundColor: c.border }]} />
            <TouchableOpacity
              style={styles.plusMenuItem}
              activeOpacity={0.7}
              onPress={() => { setPlusMenuOpen(false); setHistoryAllSessions(true); setHistoryHideTabs(false); setHistoryModalOpen(true); }}
            >
              <Text style={{ color: c.text, fontSize: 14 }}>☰ {t('history.title')}</Text>
            </TouchableOpacity>
          </View>
        ) : null}
      </View>
      {/* 历史对话弹框：由右上角「+」打开 */}
      {built.current ? (
        <HistoryDrawer
          key={`${historyAllSessions ? 'all' : 'current'}-${historyHideTabs ? 'notabs' : 'tabs'}`}
          currentSessionId={built.current.session.id}
          refreshTick={historyTick}
          visible={historyModalOpen}
          onClose={() => setHistoryModalOpen(false)}
          initialAllSessions={historyAllSessions}
          hideTabs={historyHideTabs}
          onSelectQuestion={confirmFollowUp}
        />
      ) : null}

      <View style={styles.stage}>
        {debug ? <Text style={styles.debugText}>{diag}</Text> : null}
        <View style={styles.orbWrap}>
          <VoiceOrb
            phase={phase}
            onPress={handleOrb}
            recognizing={recognizing}
            onStage={setOrbStage}
            answering={phase === 'answering'}
            speakingNow={speaking}
          />
          {/* 数据报表/列表到达后先露小圆球：贴屏幕最右、垂直在光球偏下，横竖屏都随屏宽计算 */}
          {(dataReport || dataList) && !dataPanelOpen ? (
            <DataPeekBall
              isList={!!dataList}
              remaining={dataPeekRemaining}
              total={DATA_PEEK_SECONDS}
              style={{ right: 12 - (winWidth - 148) / 2, bottom: 24 }}
              onPress={() => setDataPanelOpen(true)}
              onClose={() => { clearDataPeekTimer(); setDataReport(null); setDataList(null); }}
            />
          ) : null}
        </View>
      </View>

      {/* 底部文字：生成/回答中显示 LLM 吐的字；听态/完成态只显示正在说的草稿。
          播报结束（done/listening/idle）不残留识别文字与回答文字。 */}
      <View style={styles.bottomText}>
        <Text style={{ color: c.text, fontSize: fs(m.fontMd), textAlign: 'center' }}>
          {phase === 'thinking' || phase === 'answering'
            ? (state.reply || asrDraft || state.transcript)
            : asrDraft}
        </Text>
      </View>

    </>
  );

  // 背景层：图片在最底，背景设置（渐变/微光）叠加其上
  const bgLayer = (
    <>
      {bgImageSource ? <Image source={bgImageSource} style={styles.bgImageAbs} resizeMode="cover" /> : null}
      {bgMode === 'gradient' ? (
        <LinearGradient
          pointerEvents="none"
          colors={
            bgImage
              ? [`rgba(${c.accentRgb},0.18)`, `rgba(${c.accentRgb},0.06)`, 'rgba(0,0,0,0)']
              : [`rgba(${c.accentRgb},0.28)`, `rgba(${c.accentRgb},0.10)`, c.bg]
          }
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.bgFill}
        />
      ) : bgMode === 'glow' ? (
        <View pointerEvents="none" style={[
          styles.glow,
          { backgroundColor: c.bgTop, opacity: bgImage ? glowOpacity() * 0.5 : glowOpacity() },
        ]} />
      ) : (
        /* 纯色：叠一层淡主题渐变，避免深色底发黑（尤其有背景图时） */
        <LinearGradient
          pointerEvents="none"
          colors={[`rgba(${c.accentRgb},0.14)`, `rgba(${c.accentRgb},0.05)`, 'rgba(0,0,0,0)']}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.bgFill}
        />
      )}
    </>
  );

  return (
    <View style={[styles.page, { backgroundColor: c.bg }]}>
      {bgLayer}
      {screen}
      {/* 数据报表 / 数据列表：点小圆球后打开详情页（与历史「查看数据详情」共用） */}
      <DataDetailPage
        visible={dataPanelOpen}
        kind={dataReport ? 'report' : 'list'}
        payload={dataReport ?? dataList}
        onClose={() => setDataPanelOpen(false)} // 返回只收起页面，小球保留；点小球 × 才彻底关闭
        onSelectQuestion={confirmFollowUp}
      />
      {/* 系统工具 open_link：用户确认后 App 内 WebView 打开链接，顶部返回关闭 */}
      <Modal visible={!!linkUrl} animationType="slide" onRequestClose={() => setLinkUrl(null)}>
        <View style={[styles.linkHead, { backgroundColor: c.bg, borderColor: c.cardBorder }]}>
          <TouchableOpacity onPress={() => setLinkUrl(null)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Text style={{ color: c.accent, fontSize: 16 }}>‹ {t('card.back')}</Text>
          </TouchableOpacity>
        </View>
        {linkUrl ? <WebView source={{ uri: linkUrl }} style={styles.linkWeb} /> : null}
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, paddingHorizontal: 18, paddingTop: 24, position: 'relative' },
  header: { position: 'relative', height: 44 },
  networkBanner: { position: 'absolute', left: '17%', width: '66%', top: 4, flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, paddingVertical: 8, paddingHorizontal: 12, borderRadius: 12 },
  // 右上角「+」：往屏幕内收一点，避免圆形按钮贴边被裁切
  plusDock: { position: 'absolute', right: 6, top: 28, zIndex: 20, alignItems: 'flex-end' },
  plusBtn: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', borderWidth: 1 },
  plusMenu: {
    marginTop: 6, minWidth: 148, borderRadius: 12, borderWidth: 1, overflow: 'hidden',
    shadowColor: '#000', shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.35, shadowRadius: 12,
    elevation: 8,
  },
  plusMenuItem: { paddingVertical: 12, paddingHorizontal: 16 },
  plusMenuDivider: { height: 1, marginHorizontal: 12 },
  stage: { alignItems: 'center', gap: 14, paddingVertical: 12 },
  orbWrap: { position: 'relative', width: 148, height: 148, alignItems: 'center', justifyContent: 'center' },
  bottomText: { position: 'absolute', left: 18, right: 18, bottom: 40 },
  debugText: { position: 'absolute', left: 12, top: 20, width: 320, color: '#ff6b6b', fontSize: 9, textAlign: 'left', flexWrap: 'wrap' },
  statusRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, flexWrap: 'wrap' },
  hint: { fontSize: 14, lineHeight: 21, textAlign: 'center' },
  phase: { fontSize: 11, paddingVertical: 3, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1 },
  info: { flex: 1 },
  glow: { position: 'absolute', top: 0, left: 0, right: 0, height: 260, opacity: 0.9 },
  bgImageAbs: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: 0.28 },
  bgFill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  // 与 DataListPanel 的 webHead 一致：顶部留 24px 避开状态栏，返回按钮不过低
  linkHead: { paddingHorizontal: 16, paddingTop: 24, paddingBottom: 8, borderBottomWidth: 1 },
  linkWeb: { flex: 1 },
});

export default App;
