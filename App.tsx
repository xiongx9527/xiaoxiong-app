/**
 * 示例应用：本地 KWS 唤醒 → ASR → LLM → TTS 播报 → 打断 的完整闭环演示。
 * 深色主题 + 中央灵犀 + 对话卡片，复刻现有 uni_app 首页效果；支持国际化与主题设置。
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Image, ScrollView, StatusBar, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { buildVoiceSession } from './src/core/factory';
import { hintFor, initLocale, onLocaleChange, t, getLocale } from './src/core/i18n';
import { installPlayers, stopPlayback } from './src/core/audio/playerSetup';
import { startMic, stopMic, getMicStats } from './src/core/audio/micStream';
import { getKwsStats } from './src/core/voice/adapters/sherpaKws';
import { getVadStats } from './src/core/voice/adapters/vad';
import { loadWakeConfig } from './src/core/session/wakeConfig';
import { loadFontConfig, fs, useFontScale } from './src/core/fontConfig';
import { m } from './src/ui/metrics';
import { loadOrbImage } from './src/core/orbConfig';
import { loadDebug, useDebug } from './src/core/debugConfig';
import { loadThink } from './src/core/thinkConfig';
import { loadAecConfig } from './src/core/aecConfig';
import { loadLlmConfig } from './src/core/llmConfig';
import { loadVoices } from './src/core/voiceConfig';
import { loadVadConfig } from './src/core/vadConfig';
import { loadBgConfig, useBgMode, getBgImage, onBgModeChange, glowOpacity } from './src/core/bgConfig';
import { initTheme, useTheme } from './src/ui/theme';
import { VoiceOrb } from './src/ui/VoiceOrb';
import { ChatCards } from './src/ui/ChatCards';
import { SettingsSheet } from './src/ui/SettingsSheet';
import type { VoiceEvent } from './src/core/voice/types';

/** 事件类型 → 界面阶段（基础 phase；answering/speaking 另用独立 state 并存显示） */
function phaseFromEvent(type: VoiceEvent['type']): string {
  if (type === 'ttsEnd' || type === 'bargeIn' || type === 'ready') return 'idle';
  if (type === 'llmStart') return 'thinking';
  if (type === 'llmDelta') return 'answering';
  if (type === 'ttsStart') return 'speaking';
  return type;
}

function App() {
  const built = useRef<ReturnType<typeof buildVoiceSession> | null>(null);
  const [phase, setPhase] = useState('preparing');
  // answering 与 speaking 独立：回答完(llmDone)不一定播报完(ttsEnd)，两个状态可并存
  const [answering, setAnswering] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  // 播报状态（小熊框右上角）：preparing/speaking/done/failed，''=无
  const [ttsStatus, setTtsStatus] = useState('');
  const [recognizing, setRecognizing] = useState(false); // listening 期间是否正在识别
  const [asrDraft, setAsrDraft] = useState(''); // 流式 ASR 草稿：边说边显示
  const [bargeInDraft, setBargeInDraft] = useState(''); // 播报期间插话识别文字
  const bargeInTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [events, setEvents] = useState<VoiceEvent[]>([]);
  // 定稿队列：ASR 识别定稿 → 入队 → 「我说」框依次显示 → 播报完成后出队（为插话排队打基础）
  const [finalizedQueue, setFinalizedQueue] = useState<Array<{ id: string; text: string }>>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const lastTapRef = useRef(0); // 防快速点击
  const [diag, setDiag] = useState('初始化中…');
  const debug = useDebug();
  useFontScale(); // 字号变化时重渲染
  const [, forceRender] = useState(0);
  const { tokens: c } = useTheme();
  const bgMode = useBgMode();
  const [bgImage, setBgImage] = useState<string | null>(getBgImage());
  useEffect(() => onBgModeChange(() => setBgImage(getBgImage())), []);

  // 调试：定时刷新麦克风/KWS 统计
  useEffect(() => {
    if (!debug) return;
    const t = setInterval(() => {
      const jsErr = (globalThis as { __LAST_JS_ERROR__?: string }).__LAST_JS_ERROR__;
      if (jsErr) {
        setDiag(`ERR:${jsErr.slice(0, 160)}`);
        return;
      }
      const mic = getMicStats();
      const kws = getKwsStats();
      const vad = getVadStats();
      setDiag(`mic:${mic.chunks} kws:${kws.calls}/${kws.detects} vad:${vad.maxRms}/${vad.voiced}/${vad.submitted}`);
    }, 500);
    return () => clearInterval(t);
  }, [debug]);

  useEffect(() => {
    let disposed = false;
    let instance: ReturnType<typeof buildVoiceSession> | null = null;
    installPlayers(); // 真机播放器注入（expo-audio + expo-speech）
    void loadWakeConfig().catch(() => undefined); // 加载页面可配的唤醒超时
    void loadFontConfig().catch(() => undefined); // 加载页面可配的字体大小
    void loadBgConfig().catch(() => undefined); // 加载页面可配的背景
    void loadOrbImage().catch(() => undefined); // 加载小熊头像
    void loadDebug().catch(() => undefined); // 加载调试模式
    void loadThink().catch(() => undefined); // 加载深度思考开关
    void loadAecConfig().catch(() => undefined); // 加载 AEC 开关
    void loadLlmConfig().catch(() => undefined); // 加载 LLM 提示配置
    void loadVoices().catch(() => undefined); // 加载系统 TTS 音色
    void loadVadConfig().catch(() => undefined); // 加载 VAD 配置
    const off = onLocaleChange(() => {
      forceRender(n => n + 1);
    });

    // 先同步创建会话（避免偏好加载阻塞导致唤醒不可用），locale 随后同步
    instance = buildVoiceSession();
    built.current = instance;
    instance.session.onEvent(e => {
      // 只有这些事件代表阶段变化；llmDelta/error 等只是辅助信息，不应覆盖 phase
      const PHASE_EVENTS = ['preparing', 'ready', 'wake', 'listening', 'thinking', 'llmStart', 'llmDelta', 'ttsStart', 'ttsEnd', 'bargeIn'];
      if (PHASE_EVENTS.includes(e.type)) {
        setPhase(phaseFromEvent(e.type));
      }
      // answering / speaking 独立并存：LLM 吐字开始回答，llmDone 结束回答；
      // TTS 开始播报，ttsEnd 结束播报。回答完不一定播报完。
      // answering 覆盖整个回答流程（吐字+播报），ttsEnd 才算走完；speaking 仅内部状态
      if (e.type === 'llmStart' || e.type === 'llmDelta') setAnswering(true);
      if (e.type === 'llmDone') setTtsStatus('preparing');   // 回复生成完，准备播报
      if (e.type === 'ttsStart') { setSpeaking(true); setTtsStatus('speaking'); }
      if (e.type === 'ttsEnd') { setAnswering(false); setSpeaking(false); setTtsStatus('done'); }
      // TTS 阶段错误 → 播报失败
      if (e.type === 'error' && (e.metadata as { phase?: string } | undefined)?.phase === 'tts') {
        setTtsStatus('failed'); setSpeaking(false);
      }
      if (e.type === 'bargeIn' || e.type === 'ready') { setAnswering(false); setSpeaking(false); setTtsStatus(''); }
      if (e.type === 'preparing') setTtsStatus('');
      if (e.type === 'speechStart') setRecognizing(true);
      if (e.type === 'asrFinal' || e.type === 'error' || e.type === 'bargeIn') setRecognizing(false);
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
        if (draftTimer.current) clearTimeout(draftTimer.current);
        setAsrDraft(e.text ?? '');
      }
      if (e.type === 'bargeIn' || e.type === 'error' || e.type === 'ready') {
        if (draftTimer.current) clearTimeout(draftTimer.current);
        setAsrDraft('');
      }
      // 定稿入队；播报完成出队（队列依次显示，后续可扩展插话优先级）
      // 新唤醒才清空「我说」框，回默认提示；播报结束保留上一轮内容
      if (e.type === 'wake') setFinalizedQueue([]);
      if (e.type === 'asrFinal') {
        const text = (e.text ?? '').trim();
        // 「我说」框显示最近一轮定稿：新一轮替换旧的
        if (text) setFinalizedQueue([{ id: e.sessionId + '-' + e.timestamp, text }]);
        // 定稿进「我说」框、送 LLM 的时机不变；草稿区文字延迟清除，让人看清楚
        if (draftTimer.current) clearTimeout(draftTimer.current);
        draftTimer.current = setTimeout(() => setAsrDraft(''), 2500);
      }
      if (e.type !== 'asrPartial') setEvents(prev => [...prev, e].slice(-30));
    });

    void Promise.all([initLocale(), initTheme()]).then(() => {
      if (disposed) return;
      forceRender(n => n + 1);

      // 麦克风实时采集：16kHz 单声道 PCM 喂给 KWS/VAD（你好小熊唤醒）
      void startMic((pcm) => instance?.session.feedAudio(pcm)).then(ok => {
        if (!ok) setEvents(prev => [...prev, {
          type: 'error', sessionId: instance!.session.id,
          timestamp: Date.now(), error: new Error('麦克风启动失败，请检查权限'),
        }]);
      });
      void instance.session.start().then(() => setDiag(`session✓ mic✓ kws✓`)).catch(err => {
        setDiag(`kws✗ ${(err as Error).message}`);
        setEvents(prev => [...prev, {
          type: 'error', sessionId: instance!.session.id,
          timestamp: Date.now(), error: err as Error,
        }]);
      });
    });

    return () => {
      disposed = true;
      off();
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
    let error: string | undefined;
    for (const e of events) {
      // transcript 由 finalizedQueue 队首提供（见下方），此处不再从 events 取
      // 思考框只显示 LLM 思考链（reasoning_content），且只在回复出来前显示：
      // 新轮开始清空上一轮；llmDone/回复一出立即清空思考框
      // 对齐 app-product：正文（llmDelta）一出即 thinkingDone=true → 思考框隐藏
      if (e.type === 'llmStart') { thinking = ''; thinkingDone = false; reply = ''; replyDone = false; }
      if (e.type === 'llmThinking') { thinking += e.text ?? ''; thinkingDone = false; }
      // 正文一流出：思考框隐藏，回复框立即显示正在生成的正文（无空窗、不重复）
      if (e.type === 'llmDelta') { thinkingDone = true; reply += e.text ?? ''; }
      if (e.type === 'llmDone') { thinkingDone = true; reply = e.text || reply; }
      if (e.type === 'ttsStart') { replyDone = true; reply = e.text || reply; }
      if (e.type === 'error') {
        // error 对象与 phase/reason 都在 metadata 里（见 VoiceSession.emit）
        const meta = e.metadata as { error?: unknown; phase?: string; reason?: string } | undefined;
        const er = meta?.error ?? e.error;
        if (er instanceof Error) error = er.message || String(er);
        else if (typeof er === 'string') error = er;
        else error = JSON.stringify(er ?? {}) || 'error';
        if (meta?.phase) error = `[${meta.phase}] ${error}`;
        if (meta?.reason) error = `${error} (${meta.reason})`;
      }
    }
    // 「我说」框显示定稿队列队首
    const shown = finalizedQueue[0]?.text ?? transcript;
    return { transcript: shown, thinking, thinkingDone, reply, replyDone, error };
  }, [events, finalizedQueue]);

  const handleOrb = () => {
    // 防快速点击：1 秒内只响应一次
    const now = Date.now();
    if (now - lastTapRef.current < 1000) return;
    lastTapRef.current = now;
    // 兜底：session 未就绪时现场创建，确保点击一定能唤醒
    if (!built.current) {
      built.current = buildVoiceSession();
      built.current.session.onEvent(e => {
        const PHASE_EVENTS = ['preparing', 'ready', 'wake', 'listening', 'thinking', 'llmStart', 'llmDelta', 'ttsStart', 'ttsEnd', 'bargeIn'];
        if (PHASE_EVENTS.includes(e.type)) setPhase(phaseFromEvent(e.type));
        if (e.type === 'llmStart' || e.type === 'llmDelta') setAnswering(true);
        if (e.type === 'llmDone') setTtsStatus('preparing');
        if (e.type === 'ttsStart') { setSpeaking(true); setTtsStatus('speaking'); }
        if (e.type === 'ttsEnd') { setAnswering(false); setSpeaking(false); setTtsStatus('done'); }
        if (e.type === 'error' && (e.metadata as { phase?: string } | undefined)?.phase === 'tts') {
          setTtsStatus('failed'); setSpeaking(false);
        }
        if (e.type === 'bargeIn' || e.type === 'ready') { setAnswering(false); setSpeaking(false); setTtsStatus(''); }
        if (e.type === 'preparing') setTtsStatus('');
        if (e.type === 'speechStart') setRecognizing(true);
        if (e.type === 'asrFinal' || e.type === 'error' || e.type === 'bargeIn') setRecognizing(false);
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
          if (draftTimer.current) clearTimeout(draftTimer.current);
          setAsrDraft(e.text ?? '');
        }
        if (e.type === 'bargeIn' || e.type === 'error' || e.type === 'ready') {
          if (draftTimer.current) clearTimeout(draftTimer.current);
          setAsrDraft('');
        }
        if (e.type === 'wake') setFinalizedQueue([]);
        if (e.type === 'asrFinal') {
          const text = (e.text ?? '').trim();
          if (text) setFinalizedQueue([{ id: e.sessionId + '-' + e.timestamp, text }]);
          setAsrDraft(prev => prev || text);
          if (draftTimer.current) clearTimeout(draftTimer.current);
          draftTimer.current = setTimeout(() => setAsrDraft(''), 2500);
        }
        if (e.type !== 'asrPartial') setEvents(prev => [...prev, e].slice(-30));
      });
      void startMic((pcm) => built.current?.session.feedAudio(pcm));
    }
    const session = built.current?.session;
    if (!session) return;
    // 用 session 实时 phase（闭包里的界面 state 可能是旧值）
    const cur = session.currentPhase;
    if (cur === 'idle') void session.pushToTalk();
    else void session.interrupt().then(() => setPhase('idle'));
  };

  // 草稿区：播报期间插话 > 识别草稿 > 仅待唤醒时显示唤醒提示；其它阶段留空（状态由状态标签显示）
  // 草稿区：插话 > 识别文字 > 各阶段提示文字（任何状态都不留空）
  const stageHint = phase === 'idle' ? t('hint.idle')
    : phase === 'preparing' ? t('hint.preparing')
    : phase === 'listening' ? (recognizing ? t('hint.recognizing') : t('hint.listening'))
    : phase === 'thinking' ? t('hint.thinking')
    : phase === 'answering' ? t('hint.answering')
    : phase === 'speaking' ? t('hint.speaking')
    : hintFor(phase, state.transcript);
  const hint = bargeInDraft
    ? t('hint.interimBargeIn', { text: bargeInDraft })
    : (asrDraft || stageHint);
  const phaseLabel = t(`phase.${phase}`);
  // 状态文字颜色按阶段区分，全部取自主题配置（不硬编码）
  const phaseColor = answering ? c.accent
    : speaking ? c.speaking
    : phase === 'thinking' ? c.accent2
    : c.accent; // 待唤醒等其余状态也用主题色，保持一致

  // 设置页是独立全屏页面：打开时不渲染主界面（避免两层叠加）
  if (settingsOpen) {
    return <SettingsSheet visible onClose={() => setSettingsOpen(false)} />;
  }

  const screen = (
    <>
      <StatusBar barStyle="light-content" />

      <View style={styles.header}>
        <TouchableOpacity
          style={[styles.gear, { backgroundColor: c.gearBg, borderColor: c.border }]}
          onPress={() => setSettingsOpen(true)}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          accessibilityLabel="设置"
        >
          <Text style={{ color: c.text, fontSize: fs(m.fontXl) }}>⚙</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.stage}>
        {debug ? <Text style={styles.debugText}>{diag}</Text> : null}
        <VoiceOrb
          phase={phase}
          onPress={handleOrb}
          recognizing={recognizing}
          answering={answering}
          speakingNow={speaking}
        />
        {/* 草稿区：颜色与「我说」框文字统一 */}
        <Text style={[styles.hint, { color: c.text, fontWeight: c.fontWeight, fontSize: fs(m.fontSm) }]}>{hint}</Text>
        {/* 状态标签：只显示「正在回答」（播报状态在小熊框右上角体现） */}
        <View style={styles.statusRow}>
          <Text style={[styles.phase, { color: phaseColor, borderColor: c.border, fontWeight: c.fontWeight, fontSize: fs(m.fontXs) }]}>
            {answering ? t('phase.answering') : phaseLabel}
          </Text>
        </View>
        {/* 错误提示：仅调试模式显示 */}
        {debug && state.error ? <Text style={[styles.errorInfo, { color: c.error }]}>{state.error}</Text> : null}
      </View>

      <ScrollView style={styles.info}>
        <ChatCards {...state} error={undefined} queued={finalizedQueue.length} ttsStatus={ttsStatus} />
      </ScrollView>
    </>
  );

  // 背景层：图片在最底，背景设置（渐变/微光）叠加其上
  const bgLayer = (
    <>
      {bgImage ? <Image source={{ uri: bgImage }} style={styles.bgImageAbs} resizeMode="cover" /> : null}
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
      ) : null}
    </>
  );

  return (
    <View style={[styles.page, { backgroundColor: c.bg }]}>
      {bgLayer}
      {screen}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, paddingHorizontal: 18, paddingTop: 24 },
  header: { flexDirection: 'row', justifyContent: 'flex-start' },
  gear: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', borderWidth: 1 },
  stage: { alignItems: 'center', gap: 14, paddingVertical: 12 },
  debugText: { position: 'absolute', left: 12, top: 20, width: 320, color: '#ff6b6b', fontSize: 9, textAlign: 'left', flexWrap: 'wrap' },
  errorInfo: { maxWidth: '92%', fontSize: 11, textAlign: 'center', paddingHorizontal: 10, paddingVertical: 4 },
  statusRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, flexWrap: 'wrap' },
  hint: { fontSize: 13, textAlign: 'center' },
  phase: { fontSize: 11, paddingVertical: 3, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1 },
  info: { flex: 1 },
  glow: { position: 'absolute', top: 0, left: 0, right: 0, height: 260, opacity: 0.9 },
  bgImageAbs: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: 0.28 },
  bgFill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
});

export default App;
