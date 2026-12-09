/**
 * 数据详情页：全屏页面（顶部返回栏 + 标题 + 报表/列表），
 * 历史对话「查看数据详情」与首页数据小圆球共用同一页面。
 */
import React from 'react';
import { Modal, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { t } from '../core/i18n';
import { useTheme } from './theme';
import { DataReportPanel } from './DataReportPanel';
import { DataListPanel } from './DataListPanel';
import type { DataReportPayload, DataListPayload } from '../core/voice/types';

interface Props {
  visible: boolean;
  kind: 'report' | 'list';
  payload: DataReportPayload | DataListPayload | null;
  onClose: () => void;
  /** 报表追问：首页需要提交问题，历史详情不需要 */
  onSelectQuestion?: (question: string) => void;
}

export function DataDetailPage({ visible, kind, payload, onClose, onSelectQuestion }: Props) {
  const { tokens: c } = useTheme();
  const { width: winWidth } = useWindowDimensions();
  return (
    <Modal visible={visible && !!payload} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.pageRoot, { backgroundColor: c.bg }]}>
        <View style={[styles.pageHead, { borderBottomColor: c.cardBorder }]}>
          <TouchableOpacity onPress={onClose} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Text style={{ color: c.accent, fontSize: 16 }}>‹ {t('card.back')}</Text>
          </TouchableOpacity>
          <Text style={[styles.pageTitle, { color: c.accent }]} numberOfLines={1}>
            {payload?.title ?? (kind === 'report' ? t('card.dataReport') : t('card.dataList'))}
          </Text>
          <View style={{ width: 60 }} />
        </View>
        <View style={styles.pageBody}>
          {kind === 'report' ? (
            <DataReportPanel
              payload={payload as DataReportPayload}
              onClose={onClose}
              onSelectQuestion={onSelectQuestion ?? (() => undefined)}
              noCollapse
              hideClose
              hideFullscreen
              fillHeight
              fillWidth={winWidth}
            />
          ) : kind === 'list' ? (
            <DataListPanel
              payload={payload as DataListPayload}
              onClose={onClose}
              inline
              noCollapse
              hideClose
            />
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  pageRoot: { flex: 1 },
  pageHead: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingTop: 24, paddingBottom: 10, borderBottomWidth: 1,
  },
  pageTitle: { flex: 1, textAlign: 'center', fontSize: 16, fontWeight: '600' },
  pageBody: { flex: 1 },
});
