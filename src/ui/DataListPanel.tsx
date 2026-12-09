/**
 * 数据列表内容（塞进通用 SidePanel 的一种场景）：
 * skill 驱动的系统工具 show_data_list 触发，条目含图标/标题，链接可打开（App 内 WebView）或复制。
 */
import React, { useState } from 'react';
import { Image, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { WebView } from 'react-native-webview';
import type { DataListPayload } from '../core/voice/types';
import { t } from '../core/i18n';
import { SidePanel } from './SidePanel';
import { useTheme } from './theme';

interface Props {
  payload: DataListPayload;
  onClose: () => void;
  /** 点条目文字触发追问（推荐追问场景），把 title 作为问题送回 LLM */
  onSelect?: (title: string) => void;
  /** 弹框内嵌模式：去掉绝对定位，供父容器居中布局 */
  inline?: boolean;
  /** 禁用收缩（弹框内用） */
  noCollapse?: boolean;
  /** 收缩态：右侧小球（暖橙 + 列表图标），与报表小球样式区分 */
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  /** 独立页面里由顶部返回栏关闭，隐藏面板自带 ✕ */
  hideClose?: boolean;
}

export function DataListPanel({ payload, onClose, onSelect, inline, noCollapse, collapsed, onToggleCollapse, hideClose }: Props) {
  const { tokens: c } = useTheme();
  // Hooks 必须在任何条件 return 之前调用（否则 collapse 切换时 hooks 数量变化会导致 React 崩溃）
  const [copiedLink, setCopiedLink] = useState<string | null>(null);
  const [copyError, setCopyError] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  // 打开链接：App 内 WebView 模态，顶部返回按钮退回列表（参照 app-product 独立 webview 页）
  const [webviewUrl, setWebviewUrl] = useState<string | null>(null);
  if (collapsed) {
    return (
      <TouchableOpacity
        onPress={onToggleCollapse}
        style={[styles.bubble, { backgroundColor: c.cardBg, borderColor: '#ff8c42', right: 12 }]}
        accessibilityLabel={t('card.dataList')}
      >
        <Text style={{ color: '#ff8c42', fontSize: 18 }}>☰</Text>
      </TouchableOpacity>
    );
  }
  const accent = payload.style?.accent ?? c.accent; // 默认跟随主题色，不再写死蓝色
  const openLink = (link?: string) => {
    if (link) setWebviewUrl(link);
  };
  const copyLink = (link?: string) => {
    if (!link) { setCopyError(true); return; }
    void Clipboard.setStringAsync(link).then(() => {
      setCopyError(false);
      setCopiedLink(link);
      setTimeout(() => setCopiedLink(prev => prev === link ? null : prev), 1500);
    }).catch(() => setCopyError(true));
  };

  return (
    <>
    <SidePanel
      inline={inline}
      noCollapse={noCollapse}
      hideClose={hideClose}
      onToggleCollapse={onToggleCollapse}
      scene={payload.scene}
      style={payload.style}
      title={`${payload.title ?? payload.skillName ?? t('card.dataList')} · ${t('card.itemCount', { n: String(payload.items.length) })}`}
      onClose={onClose}
    >
      <ScrollView style={styles.list} nestedScrollEnabled>
        {payload.items.map((item, i) => (
          <View key={i} style={[
            styles.item,
            payload.style?.compact && styles.itemCompact,
            { borderBottomColor: c.cardBorder },
            selectedIndex === i && [styles.itemSelected, { backgroundColor: c.cardBg, borderLeftColor: accent }],
          ]}>
            <TouchableOpacity
              style={styles.itemMain}
              onPress={() => {
                setSelectedIndex(i);
                if (onSelect) { onSelect(item.title); onClose(); }
              }}
              activeOpacity={0.6}
            >
              {item.icon ? <Image source={{ uri: item.icon }} style={styles.itemIcon} /> : null}
              <Text style={[styles.itemTitle, { color: selectedIndex === i ? accent : c.text }]} numberOfLines={2}>{item.title}</Text>
            </TouchableOpacity>
            {item.link ? (
              <View style={styles.actions}>
                <TouchableOpacity onPress={() => openLink(item.link)} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }} style={styles.actionBtn} accessibilityLabel={t('card.open')}>
                  <Image source={require('../../assets/icons/open.png')} style={styles.actionIcon} />
                </TouchableOpacity>
                <TouchableOpacity onPress={() => copyLink(item.link)} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }} style={styles.actionBtn} accessibilityLabel={t('card.copy')}>
                  {copiedLink === item.link
                    ? <Text style={[styles.actionIconText, { color: accent }]}>✓</Text>
                    : <Image source={require('../../assets/icons/copy.png')} style={[styles.actionIcon, copyError && styles.iconError]} />}
                </TouchableOpacity>
                {/* 分享先占位，不响应 */}
                <Image source={require('../../assets/icons/share.png')} style={[styles.actionIcon, styles.iconMuted]} />
              </View>
            ) : null}
          </View>
        ))}
      </ScrollView>
    </SidePanel>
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
  list: { flexGrow: 0 },
  bubble: { position: 'absolute', top: 96, width: 44, height: 44, borderRadius: 22, borderWidth: 2, alignItems: 'center', justifyContent: 'center', zIndex: 10 },
  item: { paddingVertical: 8, borderBottomWidth: 1, borderLeftWidth: 0 },
  itemCompact: { paddingVertical: 4 },
  itemSelected: { borderLeftWidth: 3, paddingLeft: 6 },
  itemMain: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  itemIcon: { width: 20, height: 20, borderRadius: 4, marginRight: 6 },
  itemTitle: { fontSize: 12, lineHeight: 18 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 4, alignItems: 'center' },
  actionBtn: { paddingVertical: 6, paddingHorizontal: 6 },
  action: { fontSize: 12 },
  actionIcon: { width: 18, height: 18, resizeMode: 'contain' },
  actionIconText: { fontSize: 17, lineHeight: 20, width: 18, height: 20, textAlign: 'center' },
  iconError: { opacity: 0.5 },
  iconMuted: { opacity: 0.55 },
  // 顶部留 24px 避开状态栏（与 App 主页面 paddingTop 一致），返回按钮不过低、黑框不过多
  webHead: { paddingHorizontal: 16, paddingTop: 24, paddingBottom: 8, borderBottomWidth: 1 },
  webview: { flex: 1 },
});
