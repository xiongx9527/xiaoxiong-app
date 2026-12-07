/**
 * 历史对话侧栏：首页左侧常驻显示当前 session 的所有对话（默认）或全部会话。
 * 有 payload 的消息（报表/列表）带按钮，点击弹框完整渲染。由设置页开关控制是否显示。
 */
import React, { useEffect, useRef, useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions, type ScrollViewInstance } from 'react-native';
import { sqlite, type ChatMessage } from '../core/storage/sqliteBridge';
import { useHistoryDays } from '../core/historyConfig';
import { t } from '../core/i18n';
import { useTheme } from './theme';
import { DataReportPanel } from './DataReportPanel';
import { DataListPanel } from './DataListPanel';
import type { DataReportPayload, DataListPayload } from '../core/voice/types';

interface Props {
  currentSessionId: string;
  /** 一轮完成时递增，触发重新加载当前会话 */
  refreshTick?: number;
}

type MediaPayload = { type: 'report'; payload: DataReportPayload } | { type: 'list'; payload: DataListPayload };

export function HistoryDrawer({ currentSessionId, refreshTick }: Props) {
  const { tokens: c } = useTheme();
  const { width: winWidth, height: winHeight } = useWindowDimensions();
  const isPortrait = winHeight > winWidth;
  // 竖屏屏窄：侧栏缩到 38% 宽、默认收缩，避免盖住中央光球；横屏 58% 宽默认展开
  const drawerW = Math.min(420, winWidth * (isPortrait ? 0.38 : 0.58));
  const [collapsed, setCollapsed] = useState(true); // 默认收起，避免挡住光球
  const drawerH = collapsed ? 44 : Math.floor(winHeight * 0.3); // 高度自适应屏高（30%），可收缩到只剩标题栏
  const [allSessions, setAllSessions] = useState(false);
  const historyDays = useHistoryDays();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const listRef = useRef<ScrollViewInstance>(null);
  // 消息变化/展开时滚到最后一条
  useEffect(() => {
    if (!collapsed && messages.length) {
      const timer = setTimeout(() => listRef.current?.scrollToEnd({ animated: false }), 50);
      return () => clearTimeout(timer);
    }
  }, [messages, collapsed]);
  const [sessions, setSessions] = useState<{ session_id: string; title: string; updated_at: number }[]>([]);
  const [activeSession, setActiveSession] = useState(currentSessionId);
  const [media, setMedia] = useState<MediaPayload | null>(null);

  const [filterSession, setFilterSession] = useState<string | null>(null); // null=不过滤（所有对话）

  useEffect(() => {
    if (!allSessions) {
      void sqlite.getHistory(currentSessionId, 100).then(setMessages);
    } else {
      void sqlite.listSessions(50).then(setSessions);
      if (filterSession) void sqlite.getHistory(filterSession, 100).then(setMessages);
      else void sqlite.getRecentHistory(historyDays, 200).then(setMessages);
    }
  }, [allSessions, currentSessionId, filterSession, historyDays, refreshTick]);
  // 当前会话视图也能看到会话标题更新（会话列表始终刷新，便于切「所有」时是最新的）
  useEffect(() => {
    void sqlite.listSessions(50).then(setSessions);
  }, [refreshTick]);

  const pickSession = (sid: string) => {
    setFilterSession(sid);
    void sqlite.getHistory(sid, 100).then(setMessages);
  };

  const openMedia = (raw: string) => {
    try { setMedia(JSON.parse(raw) as MediaPayload); } catch { /* ignore */ }
  };

  // 收缩态：只显示一个小圆球，点击展开
  if (collapsed) {
    return (
      <TouchableOpacity
        onPress={() => setCollapsed(false)}
        style={[styles.bubble, { backgroundColor: c.accent, borderColor: c.accent }]}
        accessibilityLabel={t('history.title')}
      >
        <Text style={{ color: '#ffffff', fontSize: 18 }}>☰</Text>
      </TouchableOpacity>
    );
  }

  return (
    <View style={[styles.root, { width: drawerW, height: drawerH, backgroundColor: c.cardBg, borderColor: c.cardBorder }]}>
      <TouchableOpacity onPress={() => setCollapsed(true)} style={[styles.head, { borderBottomColor: c.cardBorder }]}>
        <Text style={[styles.title, { color: c.accent }]} numberOfLines={1}>{t('history.title')}</Text>
      </TouchableOpacity>
      <>
          {/* 范围切换：当前会话 / 所有会话 */}
          <View style={styles.scopeRow}>
            <TouchableOpacity
              onPress={() => setAllSessions(false)}
              style={[styles.scopeBtn, !allSessions && { backgroundColor: `rgba(${c.accentRgb},0.2)`, borderColor: c.accent }]}
            >
              <Text style={{ color: !allSessions ? c.accent : c.textDim, fontSize: 11 }}>{t('history.current')}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setAllSessions(true)}
              style={[styles.scopeBtn, allSessions && { backgroundColor: `rgba(${c.accentRgb},0.2)`, borderColor: c.accent }]}
            >
              <Text style={{ color: allSessions ? c.accent : c.textDim, fontSize: 11 }}>{t('history.all')}</Text>
            </TouchableOpacity>
          </View>
          {/* 所有会话横向列表 */}
          {allSessions ? (
            <ScrollView horizontal style={styles.sessionStrip}>
              {sessions.map(s => (
                <TouchableOpacity
                  key={s.session_id}
                  onPress={() => pickSession(s.session_id)}
                  style={[styles.sessionChip, s.session_id === activeSession && { borderColor: c.accent }]}
                >
                  <Text style={{ color: s.session_id === activeSession ? c.accent : c.text, fontSize: 10 }} numberOfLines={1}>
                    {s.title}
                  </Text>
                  <Text style={{ color: c.textDim, fontSize: 9 }}>{new Date(s.updated_at).toLocaleDateString()}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          ) : null}
          {/* 消息列表 */}
          <ScrollView ref={listRef} style={styles.body}>
            {messages.length === 0 ? <Text style={[styles.empty, { color: c.textDim }]}>{t('history.empty')}</Text> : null}
            {messages.map((m, i) => {
              let mediaKind: 'report' | 'list' | 'timeout' | null = null;
              if (m.payload) {
                try {
                  const t = (JSON.parse(m.payload) as { type?: string }).type;
                  mediaKind = t === 'report' || t === 'list' || t === 'timeout' ? t : null;
                } catch { /* ignore */ }
              }
              return (
                <View key={i} style={[styles.msg, m.role === 'user' ? styles.userMsg : styles.assistantMsg]}>
                  <View style={styles.msgHead}>
                    <Text style={[styles.msgRole, { color: m.role === 'user' ? c.accent : c.accent2 }]}>
                      {m.role === 'user' ? t('history.me') : t('history.bot')}
                    </Text>
                    <Text style={[styles.msgTime, { color: c.textDim }]}>
                      {new Date(m.created_at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                    </Text>
                  </View>
                  <Text style={[styles.msgText, { color: c.text }]} numberOfLines={4}>{m.content}</Text>
                  {m.role === 'assistant' && (mediaKind === 'report' || mediaKind === 'list') ? (
                    <TouchableOpacity onPress={() => openMedia(m.payload!)} style={[styles.mediaBtn, { borderColor: c.accent }]}>
                      <Text style={{ color: c.accent, fontSize: 10 }}>{t('history.viewMedia')}</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              );
            })}
          </ScrollView>
        </>
      {/* payload 弹框：完整渲染报表/列表 */}
      <Modal visible={!!media} animationType="fade" onRequestClose={() => setMedia(null)} transparent>
        <View style={styles.mediaBackdrop}>
          <TouchableOpacity style={styles.mediaClose} onPress={() => setMedia(null)}>
            <Text style={{ color: '#fff', fontSize: 20 }}>✕</Text>
          </TouchableOpacity>
          <View style={styles.mediaContent}>
            {media?.type === 'report' ? (
              <DataReportPanel payload={media.payload} onClose={() => setMedia(null)} onSelectQuestion={() => undefined} noCollapse />
            ) : media?.type === 'list' ? (
              <DataListPanel payload={media.payload} onClose={() => setMedia(null)} inline noCollapse />
            ) : null}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  bubble: { width: 44, height: 44, borderRadius: 22, borderWidth: 2, alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 4, elevation: 4 },
  root: { borderWidth: 1, borderRadius: 10, overflow: 'hidden' },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 10, paddingVertical: 8, borderBottomWidth: 1 },
  title: { fontSize: 13, fontWeight: '600' },
  scopeRow: { flexDirection: 'row', gap: 6, paddingHorizontal: 8, paddingVertical: 6 },
  scopeBtn: { flex: 1, paddingVertical: 6, alignItems: 'center', borderRadius: 6, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  sessionStrip: { maxHeight: 46, paddingHorizontal: 8 },
  sessionChip: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)', marginRight: 6, maxWidth: 120 },
  body: { flexGrow: 0, maxHeight: 320, paddingHorizontal: 8, paddingVertical: 6 },
  empty: { textAlign: 'center', padding: 20, fontSize: 12 },
  msg: { padding: 8, borderRadius: 8, marginBottom: 6 },
  userMsg: { alignSelf: 'flex-end', maxWidth: '90%', backgroundColor: 'rgba(255,255,255,0.06)' },
  assistantMsg: { alignSelf: 'flex-start', maxWidth: '95%', backgroundColor: 'rgba(255,255,255,0.045)' },
  msgHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 3 },
  msgRole: { fontSize: 11, fontWeight: '700' },
  msgTime: { fontSize: 9 },
  msgText: { fontSize: 11, lineHeight: 16 },
  mediaBtn: { marginTop: 6, paddingVertical: 4, paddingHorizontal: 8, borderRadius: 5, borderWidth: 1, alignSelf: 'flex-start' },
  mediaBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'center', alignItems: 'center' },
  mediaClose: { position: 'absolute', top: 50, right: 20, zIndex: 10 },
  mediaContent: { width: '96%', maxHeight: '92%' },
});
