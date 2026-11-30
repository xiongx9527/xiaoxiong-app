/**
 * 示例应用：本地 KWS 唤醒 → ASR → LLM → TTS 播报 → 打断 的完整闭环演示。
 * 深色主题 + 中央光球 + 对话卡片，复刻现有 uni_app 首页效果；支持国际化与主题设置。
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StatusBar, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { buildVoiceSession } from './src/core/factory';
import { hintFor, initLocale, onLocaleChange, t, getLocale } from './src/core/i18n';
import { setNodeLocale } from './src/core/nodejs/runtime';
import { installPlayers, stopPlayback } from './src/core/audio/playerSetup';
import { initTheme, useTheme } from './src/ui/theme';
import { VoiceOrb } from './src/ui/VoiceOrb';
import { ChatCards } from './src/ui/ChatCards';
import { SettingsSheet } from './src/ui/SettingsSheet';
import type { VoiceEvent } from './src/core/voice/types';

function App() {
  const built = useRef<ReturnType<typeof buildVoiceSession> | null>(null);
  const [phase, setPhase] = useState('idle');
  const [events, setEvents] = useState<VoiceEvent[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [, forceRender] = useState(0);
  const { tokens: c } = useTheme();

  useEffect(() => {
    let disposed = false;
    let instance: ReturnType<typeof buildVoiceSession> | null = null;
    installPlayers(); // 真机播放器注入（expo-av + expo-speech）
    const off = onLocaleChange(() => {
      forceRender(n => n + 1);
      setNodeLocale(getLocale()); // 语言切换时同步
    });

    // 等偏好加载完成后再构建会话：唤醒词等配置依赖 i18n 的 locale
    void Promise.all([initLocale(), initTheme()]).then(() => {
      if (disposed) return;
      forceRender(n => n + 1);
      setNodeLocale(getLocale());

      instance = buildVoiceSession();
      built.current = instance;
      instance.session.onEvent(e => {
        setPhase(e.type === 'ttsEnd' ? 'idle' : e.type);
        setEvents(prev => [...prev, e].slice(-30));
      });

      // 真实项目：接入麦克风 16kHz 单声道 PCM 流（sherpa-onnx 已做重采样）：
      // const pcmStream = createPcmLiveStream({ sampleRate: 16000, channels: 1,
      //   onData: pcm => instance.session.feedAudio(pcm) });
      // pcmStream.start();
      void instance.session.start().catch(err => {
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
      if (e.type === 'asrFinal') transcript = e.text ?? '';
      if (e.type === 'llmDelta') thinking += e.text ?? '';
      if (e.type === 'llmDone') { thinkingDone = true; reply = e.text ?? reply; }
      if (e.type === 'ttsStart') { replyDone = true; reply = e.text ?? reply; }
      if (e.type === 'error') error = e.error?.message ?? 'error';
    }
    return { transcript, thinking, thinkingDone, reply, replyDone, error };
  }, [events]);

  const handleOrb = () => {
    const session = built.current?.session;
    if (!session) return;
    if (session.currentPhase === 'speaking') void session.interrupt();
    else void session.pushToTalk();
  };

  const hint = hintFor(phase, state.transcript);
  const phaseLabel = t(`phase.${phase}`);

  return (
    <View style={[styles.page, { backgroundColor: c.bg }]}>
      <StatusBar barStyle="light-content" />

      <View style={styles.header}>
        <TouchableOpacity
          style={[styles.gear, { backgroundColor: c.gearBg, borderColor: c.border }]}
          onPress={() => setSettingsOpen(true)}
        >
          <Text style={{ color: c.textDim, fontSize: 15 }}>⚙</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.stage}>
        <VoiceOrb phase={phase} onPress={handleOrb} />
        <Text style={[styles.hint, { color: c.textDim }]}>{hint}</Text>
        {phase !== 'idle' ? (
          <Text style={[styles.phase, { color: c.textMuted, borderColor: c.border }]}>{phaseLabel}</Text>
        ) : null}
      </View>

      <ScrollView style={styles.info}>
        <ChatCards {...state} />
      </ScrollView>

      <SettingsSheet visible={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, paddingHorizontal: 18, paddingTop: 12 },
  header: { flexDirection: 'row', justifyContent: 'flex-start' },
  gear: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', borderWidth: 1 },
  stage: { alignItems: 'center', gap: 14, paddingVertical: 12 },
  hint: { fontSize: 13, textAlign: 'center' },
  phase: { fontSize: 11, paddingVertical: 3, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1 },
  info: { flex: 1 },
});

export default App;
