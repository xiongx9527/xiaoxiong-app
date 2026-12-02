/** 对话卡片区：对应现有首页 .cards 的「你 / 思考中 / 助手」三张卡片。 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { t } from '../core/i18n';
import { useTheme } from './theme';

interface Props {
  transcript: string;
  thinking: string;
  thinkingDone: boolean;
  reply: string;
  replyDone: boolean;
  error?: string;
  /** 定稿队列里还在等待的条数（含当前显示的一条） */
  queued?: number;
  /** 播报状态：preparing/speaking/done/failed，显示在「小熊」框右上角 */
  ttsStatus?: string;
}

/** 播报状态 → 文案 */
function ttsStatusText(status?: string): string {
  switch (status) {
    case 'preparing': return t('card.ttsPreparing');
    case 'speaking': return t('card.ttsSpeaking');
    case 'done': return t('card.ttsDone');
    case 'failed': return t('card.ttsFailed');
    default: return '';
  }
}

export function ChatCards({ transcript, thinking, thinkingDone, reply, replyDone, error, queued = 0, ttsStatus = '' }: Props) {
  const { tokens: c } = useTheme();
  return (
    <View style={styles.cards}>
      <View style={[styles.card, { backgroundColor: c.cardBg, borderColor: c.cardBorder }]}>
        <View style={styles.head}>
          <Text style={[styles.label, { color: c.textDim }]}>{t('card.you')}</Text>
          {queued > 1 ? <Text style={[styles.badge, { color: c.accent }]}>{t('card.queued', { n: String(queued - 1) })}</Text> : null}
        </View>
        <Text style={[styles.text, { color: c.text }]}>{transcript || t('card.youPlaceholder')}</Text>
      </View>

      {/* 对齐 app-product：思考中、未完成、且回复未出时才显示；回复一出即隐藏 */}
      {thinking && !thinkingDone && !reply ? (
        <View style={[styles.card, { backgroundColor: c.cardBg, borderColor: c.cardBorder }]}>
          <View style={styles.head}>
            <Text style={[styles.label, { color: c.textDim }]}>{t('card.thinking')}</Text>
            <Text style={[styles.badge, { color: thinkingDone ? c.speaking : c.accent2 }]}>
              {thinkingDone ? t('card.done') : t('card.generating')}
            </Text>
          </View>
          <Text style={[styles.text, { color: c.textDim }]}>{thinking.slice(-240)}</Text>
        </View>
      ) : null}

      {reply ? (
        <View style={[styles.card, { backgroundColor: c.cardBg, borderColor: c.cardBorder }]}>
          <View style={styles.head}>
            <Text style={[styles.label, { color: c.textDim }]}>{t('card.assistant')}</Text>
            {/* 右上角：播报状态（准备播报/正在播报/播报完成/播报失败）；无播报状态时显示生成状态 */}
            {ttsStatus ? (
              <Text style={[styles.badge, {
                color: ttsStatus === 'failed' ? c.error
                  : ttsStatus === 'done' ? c.speaking
                  : ttsStatus === 'speaking' ? c.accent : c.accent2,
              }]}>{ttsStatusText(ttsStatus)}</Text>
            ) : (
              <Text style={[styles.badge, { color: replyDone ? c.speaking : c.accent2 }]}>
                {replyDone ? t('card.done') : t('card.generating')}
              </Text>
            )}
          </View>
          <Text style={[styles.text, { color: c.text }]}>{reply}</Text>
        </View>
      ) : null}

      {error ? <Text style={[styles.error, { color: c.error }]}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  cards: { gap: 12, width: '100%' },
  card: { padding: 14, borderRadius: 16, borderWidth: 1 },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  label: { fontSize: 12, fontWeight: '600' },
  badge: { fontSize: 10 },
  text: { fontSize: 14, lineHeight: 21 },
  error: { fontSize: 12, textAlign: 'center' },
});
