/**
 * 侧边数据列表浮层：skill 驱动的系统工具 show_data_list 触发。
 * 场景样式由客户端内置表提供（不同场景不同外观），payload.style 可覆盖白名单字段。
 */
import React, { useState } from 'react';
import { Image, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { WebView } from 'react-native-webview';
import type { DataListPayload } from '../core/voice/types';
import { t } from '../core/i18n';
import { useTheme } from './theme';

interface SceneStyle {
  accent: string;
  icon?: string;
  compact?: boolean;
}

/** 客户端基础场景样式表：不同场景不同外观，新场景在这里加一条 */
const SCENE_STYLES: Record<string, SceneStyle> = {
  deals: { accent: '#ff8c42' }, // 好价：暖橙
};
/** 默认样式：scene 缺失或未登记时回退，保证不出现裸列表 */
const DEFAULT_STYLE: SceneStyle = { accent: '#5b8cff' };

/** 场景样式解析：白名单样式表 + 默认回退 + payload.style 覆盖 */
export function resolveSceneStyle(scene?: string, style?: DataListPayload['style']): SceneStyle {
  const base = (scene && SCENE_STYLES[scene]) || DEFAULT_STYLE;
  if (!style) return { ...base };
  return {
    accent: style.accent ?? base.accent,
    icon: style.icon ?? base.icon,
    compact: style.compact ?? base.compact,
  };
}

interface Props {
  payload: DataListPayload;
  onClose: () => void;
}

export function DataListPanel({ payload, onClose }: Props) {
  const { tokens: c } = useTheme();
  const style = resolveSceneStyle(payload.scene, payload.style);
  const [copiedLink, setCopiedLink] = useState<string | null>(null);
  // 打开链接：App 内 WebView 模态，顶部返回按钮退回列表（参照 app-product 的独立 webview 页）
  const [webviewUrl, setWebviewUrl] = useState<string | null>(null);
  const openLink = (link?: string) => {
    if (link) setWebviewUrl(link);
  };
  const copyLink = (link?: string) => {
    if (!link) return;
    void Clipboard.setStringAsync(link).then(() => {
      setCopiedLink(link);
      setTimeout(() => setCopiedLink(prev => prev === link ? null : prev), 1500);
    }).catch(() => undefined);
  };

  return (
    <>
    <View style={[styles.panel, { backgroundColor: c.cardBg, borderColor: c.cardBorder }]}>
      <View style={styles.head}>
        {style.icon ? <Image source={{ uri: style.icon }} style={styles.headIcon} /> : null}
        <Text style={[styles.title, { color: c.text }]} numberOfLines={1}>
          {t('card.dataList')}{payload.scene ? ` · ${payload.scene}` : ''}
        </Text>
        <TouchableOpacity onPress={onClose} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
          <Text style={{ color: c.textDim, fontSize: 18, lineHeight: 20 }}>×</Text>
        </TouchableOpacity>
      </View>
      <ScrollView style={styles.list} nestedScrollEnabled>
        {payload.items.map((item, i) => (
          <View key={i} style={[styles.item, style.compact && styles.itemCompact, { borderBottomColor: c.cardBorder }]}>
            {item.icon ? <Image source={{ uri: item.icon }} style={styles.itemIcon} /> : null}
            <Text style={[styles.itemTitle, { color: c.text }]} numberOfLines={2}>{item.title}</Text>
            {item.link ? (
              <View style={styles.actions}>
                <TouchableOpacity onPress={() => openLink(item.link)}>
                  <Text style={[styles.action, { color: style.accent }]}>{t('card.open')}</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => copyLink(item.link)}>
                  <Text style={[styles.action, { color: c.textDim }]}>
                    {copiedLink === item.link ? t('card.copied') : t('card.copy')}
                  </Text>
                </TouchableOpacity>
                {/* 分享先占位，不响应 */}
                <Text style={[styles.action, { color: c.textDim }]}>{t('card.share')}</Text>
              </View>
            ) : null}
          </View>
        ))}
      </ScrollView>
    </View>
    {/* 应用内网页：顶部返回按钮退回列表，可返回（参照 app-product 独立 webview 页） */}
    <Modal visible={!!webviewUrl} animationType="slide" onRequestClose={() => setWebviewUrl(null)}>
      <View style={[styles.webHead, { backgroundColor: c.bg, borderColor: c.cardBorder }]}>
        <TouchableOpacity onPress={() => setWebviewUrl(null)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
          <Text style={{ color: c.accent, fontSize: 16 }}>‹ {t('card.back')}</Text>
        </TouchableOpacity>
      </View>
      {webviewUrl ? <WebView source={{ uri: webviewUrl }} style={styles.webview} /> : null}
    </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  panel: {
    position: 'absolute',
    right: 12,
    top: 80,
    width: '38%',
    maxHeight: '60%',
    borderRadius: 16,
    borderWidth: 1,
    padding: 10,
    zIndex: 10,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 },
  headIcon: { width: 18, height: 18, borderRadius: 4 },
  title: { flex: 1, fontSize: 13, fontWeight: '600' },
  list: { flexGrow: 0 },
  item: { paddingVertical: 8, borderBottomWidth: 1 },
  itemCompact: { paddingVertical: 4 },
  itemIcon: { width: 20, height: 20, borderRadius: 4, marginRight: 6 },
  itemTitle: { fontSize: 12, lineHeight: 18 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 4 },
  action: { fontSize: 11 },
  webHead: { paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1 },
  webview: { flex: 1 },
});
