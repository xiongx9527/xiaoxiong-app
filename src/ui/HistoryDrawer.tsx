/**
 * 历史对话侧栏：首页左侧常驻显示当前 session 的所有对话（默认）或全部会话。
 * 有 payload 的消息（报表/列表）带按钮，点击弹框完整渲染。由首页右上角「+」菜单打开。
 */
import React, { useEffect, useRef, useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View, type ScrollViewInstance } from 'react-native';
import { sqlite, type ChatMessage } from '../core/storage/sqliteBridge';
import { useHistoryDays } from '../core/historyConfig';
import { t } from '../core/i18n';
import { useTheme } from './theme';
import { DataDetailView } from './DataDetailPage';
import type { DataReportPayload, DataListPayload } from '../core/voice/types';

interface Props {
  currentSessionId: string;
  /** 一轮完成时递增，触发重新加载当前会话 */
  refreshTick?: number;
  /** 由首页「+」菜单控制显示 */
  visible: boolean;
  onClose: () => void;
  /** 初始是否「所有会话」模式（默认 true） */
  initialAllSessions?: boolean;
  /** 隐藏「当前会话/所有会话」tab（设置页「所有会话」入口用，只显示所有会话） */
  hideTabs?: boolean;
  /** 详情页追问回调：历史详情也显示追问列表，点条目关历史页并提交问题 */
  onSelectQuestion?: (question: string) => void;
}

type MediaPayload = { type: 'report'; payload: DataReportPayload } | { type: 'list'; payload: DataListPayload };

// 不用 toLocaleTimeString/toLocaleDateString：Hermes 的 Intl 支持不一致，
// 用 getHours/getDate 手动格式化更可控；显示完整年月日+时分，跨天不混淆。
const pad2 = (n: number) => String(n).padStart(2, '0');
function formatMessageTime(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function HistoryDrawer({ currentSessionId, refreshTick, visible, onClose, initialAllSessions, hideTabs, onSelectQuestion }: Props) {
  const { tokens: c } = useTheme();
  // 历史页内两个 tab：当前会话 / 所有会话（默认跟随入口 initialAllSessions）
  const [allSessions, setAllSessions] = useState(initialAllSessions ?? true);
  const historyDays = useHistoryDays();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  // 查询：关键词本地过滤 + 时间范围（仅「所有会话」用；天数走 getRecentHistory）
  const [query, setQuery] = useState('');
  const [daysFilter, setDaysFilter] = useState<number>(historyDays);
  // 分页：只渲染最近 pageSize 条，向上滑到顶部自动加载更早的一页（保持位置）
  const PAGE_SIZE = 30;
  const [page, setPage] = useState(1);
  const listRef = useRef<ScrollViewInstance>(null);
  const loadMoreLock = useRef(false);
  const restoreOffset = useRef<number | null>(null);
  const initialScroll = useRef(true);
  // onContentSizeChange：首次打开滚到最新（底部）；加载更早后恢复滚动位置（距底部距离不变）
  const onContentSize = (_w: number, contentHeight: number) => {
    if (restoreOffset.current !== null) {
      const distFromBottom = restoreOffset.current;
      restoreOffset.current = null;
      listRef.current?.scrollTo({ y: Math.max(0, contentHeight - distFromBottom), animated: false });
      loadMoreLock.current = false;
      return;
    }
    if (initialScroll.current && visible && pagedMessages.length) {
      initialScroll.current = false;
      listRef.current?.scrollToEnd({ animated: false });
    }
  };
  const [media, setMedia] = useState<MediaPayload | null>(null);

  // 切换范围/查询条件时回到第 1 页，并重新滚到最新
  useEffect(() => {
    setPage(1);
    initialScroll.current = true;
    restoreOffset.current = null;
    loadMoreLock.current = false;
  }, [allSessions, query, daysFilter, currentSessionId]);

  useEffect(() => {
    if (!allSessions) {
      void sqlite.getHistory(currentSessionId, 100).then(setMessages);
    } else {
      void sqlite.getRecentHistory(daysFilter, 300).then(setMessages);
    }
  }, [allSessions, currentSessionId, daysFilter, refreshTick]);
  // 关键词过滤（本地，不查库）：用户问题/回复内容包含 query 即命中；空 query 不过滤
  const visibleMessages = query.trim()
    ? messages.filter(m => m.content.toLowerCase().includes(query.trim().toLowerCase()))
    : messages;
  // 分页：只渲染最近 page*PAGE_SIZE 条（最新在底部），向上滑到顶部加载更早的一页
  const pagedMessages = visibleMessages.slice(Math.max(0, visibleMessages.length - page * PAGE_SIZE));
  const hasOlder = page * PAGE_SIZE < visibleMessages.length;
  // 向上滑到顶部加载更早：记住加载前的高度与位移，内容变高后用「新增高度」回滚，保持视觉位置连续
  const loadEarlier = (contentHeight: number, offsetY: number) => {
    if (!hasOlder || loadMoreLock.current) return;
    loadMoreLock.current = true;
    restoreOffset.current = contentHeight - offsetY; // 距底部的距离，加载后据此回滚
    setPage(p => p + 1);
  };

  // 查看数据详情：在同一个 Modal 内切换内容（iOS 上两个 Modal 快速 present/dismiss 会崩）
  const openMedia = (raw: string) => {
    try { setMedia(JSON.parse(raw) as MediaPayload); } catch { /* ignore */ }
  };
  const goBack = () => {
    if (media) setMedia(null); // 详情 → 返回历史列表（同一 Modal，不切换 Modal）
    else onClose();            // 历史列表 → 关闭整个 Modal
  };

  return (
    <>
      <Modal visible={visible} animationType="slide" onRequestClose={goBack}>
        {media ? (
          <DataDetailView
            kind={media.type}
            payload={media.payload}
            onClose={() => setMedia(null)}
            onSelectQuestion={onSelectQuestion}
          />
        ) : (
        <View style={[styles.pageRoot, { backgroundColor: c.bg }]}>
          <View style={[styles.pageHead, { borderBottomColor: c.cardBorder }]}>
            <TouchableOpacity onPress={goBack} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Text style={{ color: c.accent, fontSize: 16 }}>‹ {t('card.back')}</Text>
            </TouchableOpacity>
            <Text style={[styles.pageTitle, { color: c.accent }]}>{t('history.title')}</Text>
            <View style={{ width: 60 }} />
          </View>
          <View style={styles.pageBody}>
            <>
          {/* 范围切换：当前会话 / 所有会话（hideTabs 时不显示，只保留所有会话列表） */}
          {!hideTabs ? <View style={styles.scopeRow}>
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
          </View> : null}
          {/* 查询栏：关键词搜索 + 时间范围（时间范围仅「所有会话」有意义） */}
          <View style={styles.queryBar}>
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={t('history.searchPlaceholder')}
              placeholderTextColor={c.textDim}
              style={[styles.searchInput, { color: c.text, borderColor: c.border, backgroundColor: c.cardBg }]}
              autoCorrect={false}
            />
            {allSessions ? (
              <View style={styles.dayFilters}>
                {[1, 3, 7, 365].map(d => (
                  <TouchableOpacity
                    key={d}
                    onPress={() => setDaysFilter(d)}
                    style={[styles.dayChip, { borderColor: daysFilter === d ? c.accent : c.border }, daysFilter === d && { backgroundColor: `rgba(${c.accentRgb},0.2)` }]}
                  >
                    <Text style={{ color: daysFilter === d ? c.accent : c.textDim, fontSize: 11 }}>
                      {d === 365 ? t('history.allTime') : t('history.days', { n: String(d) })}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            ) : null}
          </View>
          {/* 消息列表 */}
          <ScrollView
            ref={listRef}
            style={styles.body}
            onContentSizeChange={onContentSize}
            onScroll={e => {
              const { contentOffset, contentSize } = e.nativeEvent;
              // 滑到顶部且还有更早的：加载下一页（在顶部追加，视觉位置保持不变）
              if (contentOffset.y <= 8 && hasOlder && contentSize.height > 0) {
                loadEarlier(contentSize.height, contentOffset.y);
              }
            }}
            scrollEventThrottle={100}
          >
            {pagedMessages.length === 0 ? <Text style={[styles.empty, { color: c.textDim }]}>{query.trim() ? t('history.noMatch') : t('history.empty')}</Text> : null}
            {pagedMessages.map((m, i) => {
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
        )}
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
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
  queryBar: { paddingHorizontal: 8, paddingBottom: 6 },
  searchInput: { borderWidth: 1, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 10, fontSize: 12 },
  dayFilters: { flexDirection: 'row', gap: 6, marginTop: 6 },
  dayChip: { paddingVertical: 5, paddingHorizontal: 12, borderRadius: 999, borderWidth: 1 },
  moreBtn: { alignSelf: 'center', paddingVertical: 8, paddingHorizontal: 20, marginTop: 4, marginBottom: 8, borderRadius: 999, borderWidth: 1 },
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
