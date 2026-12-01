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
}

export function ChatCards({ transcript, thinking, thinkingDone, reply, replyDone, error, queued = 0 }: Props) {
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

      {thinking ? (
        <View style={[styles.card, { backgroundColor: c.cardBg, borderColor: c.cardBorder }]}>
          <View style={styles.head}>
            <Text style={[styles.label, { color: c.textDim }]}>{t('card.thinking')}</Text>
            <Text style={[styles.badge, { color: thinkingDone ? c.speaking : '#c9b8ff' }]}>
              {thinkingDone ? t('card.done') : t('card.generating')}
            </Text>
          </View>
          <Text style={[styles.text, { color: c.textDim }]}>{thinking.slice(-120)}</Text>
        </View>
      ) : null}

      {reply ? (
        <View style={[styles.card, { backgroundColor: c.cardBg, borderColor: c.cardBorder }]}>
          <View style={styles.head}>
            <Text style={[styles.label, { color: c.textDim }]}>{t('card.assistant')}</Text>
            <Text style={[styles.badge, { color: replyDone ? c.speaking : '#c9b8ff' }]}>
              {replyDone ? t('card.done') : t('card.generating')}
            </Text>
          </View>
          <Text style={[styles.text, { color: c.text }]}>{reply}</Text>
        </View>
      ) : null}

      {error ? <Text style={[styles.error, { color: '#ff8ab5' }]}>{error}</Text> : null}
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
