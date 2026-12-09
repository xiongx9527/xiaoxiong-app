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
import { DataDetailPage } from './DataDetailPage';
import type { DataReportPayload, DataListPayload } from '../core/voice/types';

interface Props {
  currentSessionId: string;
  /** 一轮完成时递增，触发重新加载当前会话 */
  refreshTick?: number;
}

type MediaPayload = { type: 'report'; payload: DataReportPayload } | { type: 'list'; payload: DataListPayload };

// 不用 toLocaleTimeString/toLocaleDateString：Hermes 的 Intl 支持不一致，
// 用 getHours/getDate 手动格式化更可控；显示完整年月日+时分，跨天不混淆。
const pad2 = (n: number) => String(n).padStart(2, '0');
function formatMessageTime(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function HistoryDrawer({ currentSessionId, refreshTick }: Props) {
  const { tokens: c } = useTheme();
  const { width: winWidth } = useWindowDimensions();
  // 历史对话改为居中弹框：宽度占满，高度最多 70% 屏高
  const [visible, setVisible] = useState(false);
  const drawerW = winWidth;
  const [allSessions, setAllSessions] = useState(false);
  const historyDays = useHistoryDays();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const listRef = useRef<ScrollViewInstance>(null);
  // 消息变化/弹框打开时滚到最后一条
  useEffect(() => {
    if (visible && messages.length) {
      const timer = setTimeout(() => listRef.current?.scrollToEnd({ animated: false }), 50);
      return () => clearTimeout(timer);
    }
  }, [messages, visible]);
  const [media, setMedia] = useState<MediaPayload | null>(null);

  useEffect(() => {
    if (!allSessions) {
      void sqlite.getHistory(currentSessionId, 100).then(setMessages);
    } else {
      void sqlite.getRecentHistory(historyDays, 200).then(setMessages);
    }
  }, [allSessions, currentSessionId, historyDays, refreshTick]);

  const openMedia = (raw: string) => {
    try { setMedia(JSON.parse(raw) as MediaPayload); } catch { /* ignore */ }
  };

  return (
    <>
      <TouchableOpacity
        onPress={() => setVisible(true)}
        style={[styles.bubble, { backgroundColor: c.gearBg, borderColor: c.border }]}
        accessibilityLabel={t('history.title')}
      >
        <Text style={{ color: c.text, fontSize: 17 }}>☰</Text>
      </TouchableOpacity>
      <Modal visible={visible} animationType="slide" onRequestClose={() => setVisible(false)}>
        <View style={[styles.pageRoot, { backgroundColor: c.bg }]}>
          <View style={[styles.pageHead, { borderBottomColor: c.cardBorder }]}>
            <TouchableOpacity onPress={() => setVisible(false)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Text style={{ color: c.accent, fontSize: 16 }}>‹ {t('card.back')}</Text>
            </TouchableOpacity>
            <Text style={[styles.pageTitle, { color: c.accent }]}>{t('history.title')}</Text>
            <View style={{ width: 60 }} />
          </View>
          <View style={styles.pageBody}>
            <>
          {/* 范围切换：当前会话 / 所有会话 */}
          <View style={styles.scopeRow}>
            <TouchableOpacity
              onPress={() => setAllSessions(false)}
              style={[styles.scopeBtn, { borderColor: allSessions ? c.border : c.accent }, !allSessions && { backgroundColor: `rgba(${c.accentRgb},0.2)` }]}
            >
              <Text style={{ color: !allSessions ? c.accent : c.textDim, fontSize: 11 }}>{t('history.current')}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setAllSessions(true)}
              style={[styles.scopeBtn, { borderColor: allSessions ? c.accent : c.border }, allSessions && { backgroundColor: `rgba(${c.accentRgb},0.2)` }]}
            >
              <Text style={{ color: allSessions ? c.accent : c.textDim, fontSize: 11 }}>{t('history.all')}</Text>
            </TouchableOpacity>
          </View>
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
                      {formatMessageTime(m.created_at)}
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
          </View>
        </View>
      </Modal>
      {/* 查看数据详情：与首页小圆球共用同一详情页 */}
      <DataDetailPage
        visible={!!media}
        kind={media?.type ?? 'report'}
        payload={media?.payload ?? null}
        onClose={() => setMedia(null)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  // 历史按钮：距屏幕右缘 4dp、顶部 28dp（用户认可的位置），设置按钮按此对齐
  bubble: { position: 'absolute', top: 28, right: 4, width: 36, height: 36, borderRadius: 18, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  // 居中弹框卡片（内容与数据弹框同款）
  root: { borderWidth: 1, borderRadius: 10, overflow: 'hidden' },
  closeBtn: { width: 24, height: 24, borderRadius: 12, backgroundColor: 'rgba(220,53,69,0.9)', alignItems: 'center', justifyContent: 'center' },
  closeText: { color: '#fff', fontSize: 13, fontWeight: '700', lineHeight: 15 },
  // 独立页面：全屏 Modal，顶部返回栏 + 标题居中
  pageRoot: { flex: 1 },
  pageHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 24, paddingBottom: 8, borderBottomWidth: 1 },
  pageTitle: { fontSize: 16, fontWeight: '600' },
  pageBody: { flex: 1 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 10, paddingVertical: 8, borderBottomWidth: 1 },
  title: { fontSize: 13, fontWeight: '600' },
  scopeRow: { flexDirection: 'row', gap: 6, paddingHorizontal: 8, paddingVertical: 6 },
  scopeBtn: { flex: 1, paddingVertical: 6, alignItems: 'center', borderRadius: 6, borderWidth: 1 },
  body: { flex: 1, paddingHorizontal: 8, paddingVertical: 6 },
  empty: { textAlign: 'center', padding: 20, fontSize: 12 },
  msg: { padding: 8, borderRadius: 8, marginBottom: 6 },
  userMsg: { alignSelf: 'flex-end', maxWidth: '90%', backgroundColor: 'rgba(255,255,255,0.06)' },
  assistantMsg: { alignSelf: 'flex-start', maxWidth: '95%', backgroundColor: 'rgba(255,255,255,0.045)' },
  msgHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 3 },
  msgRole: { fontSize: 11, fontWeight: '700' },
  msgTime: { fontSize: 9 },
  msgText: { fontSize: 11, lineHeight: 16 },
  mediaBtn: { marginTop: 6, paddingVertical: 4, paddingHorizontal: 8, borderRadius: 5, borderWidth: 1, alignSelf: 'flex-start' },
  mediaBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'center', alignItems: 'center' },
  mediaContent: { width: '96%', maxHeight: '92%' },
});
