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
import { loadFontConfig } from './src/core/fontConfig';
import { loadOrbImage } from './src/core/orbConfig';
import { loadDebug, useDebug } from './src/core/debugConfig';
import { loadVoices } from './src/core/voiceConfig';
import { loadVadConfig } from './src/core/vadConfig';
import { loadBgConfig, useBgMode, getBgImage, onBgModeChange, glowOpacity } from './src/core/bgConfig';
import { initTheme, useTheme } from './src/ui/theme';
import { VoiceOrb } from './src/ui/VoiceOrb';
import { ChatCards } from './src/ui/ChatCards';
import { SettingsSheet } from './src/ui/SettingsSheet';
import type { VoiceEvent } from './src/core/voice/types';

function App() {
  const built = useRef<ReturnType<typeof buildVoiceSession> | null>(null);
  const [phase, setPhase] = useState('preparing');
  const [recognizing, setRecognizing] = useState(false); // listening 期间是否正在识别
  const [events, setEvents] = useState<VoiceEvent[]>([]);
  // 定稿队列：ASR 识别定稿 → 入队 → 「我说」框依次显示 → 播报完成后出队（为插话排队打基础）
  const [finalizedQueue, setFinalizedQueue] = useState<Array<{ id: string; text: string }>>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const lastTapRef = useRef(0); // 防快速点击
  const [diag, setDiag] = useState('初始化中…');
  const debug = useDebug();
  const [, forceRender] = useState(0);
  const { tokens: c } = useTheme();
  const bgMode = useBgMode();
  const [bgImage, setBgImage] = useState<string | null>(getBgImage());
  useEffect(() => onBgModeChange(() => setBgImage(getBgImage())), []);

  // 调试：定时刷新麦克风/KWS 统计
  useEffect(() => {
    if (!debug) return;
    const t = setInterval(() => {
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
      const PHASE_EVENTS = ['preparing', 'ready', 'wake', 'listening', 'thinking', 'speaking', 'ttsStart', 'ttsEnd', 'bargeIn'];
      if (PHASE_EVENTS.includes(e.type)) {
        setPhase(e.type === 'ttsEnd' || e.type === 'bargeIn' || e.type === 'ready' ? 'idle' : e.type);
      }
      if (e.type === 'speechStart') setRecognizing(true);
      if (e.type === 'asrFinal' || e.type === 'error' || e.type === 'bargeIn') setRecognizing(false);
      // 定稿入队；播报完成出队（队列依次显示，后续可扩展插话优先级）
      if (e.type === 'asrFinal') {
        const text = (e.text ?? '').trim();
        if (text) setFinalizedQueue(q => [...q, { id: e.sessionId + '-' + e.timestamp, text }]);
      }
      if (e.type === 'ttsEnd') setFinalizedQueue(q => q.slice(1));
      setEvents(prev => [...prev, e].slice(-30));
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
      if (e.type === 'llmDelta') thinking += e.text ?? '';
      if (e.type === 'llmDone') { thinkingDone = true; reply = e.text ?? reply; }
      if (e.type === 'ttsStart') { replyDone = true; reply = e.text ?? reply; }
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
        const PHASE_EVENTS = ['preparing', 'ready', 'wake', 'listening', 'thinking', 'speaking', 'ttsStart', 'ttsEnd', 'bargeIn'];
        if (PHASE_EVENTS.includes(e.type)) setPhase(e.type === 'ttsEnd' || e.type === 'bargeIn' || e.type === 'ready' ? 'idle' : e.type);
        if (e.type === 'speechStart') setRecognizing(true);
      if (e.type === 'asrFinal' || e.type === 'error' || e.type === 'bargeIn') setRecognizing(false);
      setEvents(prev => [...prev, e].slice(-30));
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

  // 草稿区：识别中显示「识别中」，定稿后交给「我说」框显示，草稿区回到阶段提示
  const hint = phase === 'listening' && recognizing
    ? t('hint.recognizing')
    : hintFor(phase, state.transcript);
  const phaseLabel = t(`phase.${phase}`);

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
          <Text style={{ color: c.text, fontSize: 20 }}>⚙</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.stage}>
        {debug ? <Text style={styles.debugText}>{diag}</Text> : null}
        <VoiceOrb phase={phase} onPress={handleOrb} />
        <Text style={[styles.hint, { color: c.textDim, fontWeight: c.fontWeight }]}>{hint}</Text>
        <Text style={[styles.phase, { color: c.textMuted, borderColor: c.border, fontWeight: c.fontWeight }]}>{phaseLabel}</Text>
      </View>

      <ScrollView style={styles.info}>
        <ChatCards {...state} queued={finalizedQueue.length} />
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
  debugText: { position: 'absolute', left: 12, top: 20, width: 140, color: '#ff6b6b', fontSize: 8, textAlign: 'left', flexWrap: 'wrap' },
  hint: { fontSize: 13, textAlign: 'center' },
  phase: { fontSize: 11, paddingVertical: 3, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1 },
  info: { flex: 1 },
  glow: { position: 'absolute', top: 0, left: 0, right: 0, height: 260, opacity: 0.9 },
  bgImageAbs: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: 0.28 },
  bgFill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
});

export default App;
