/**
 * 通用侧边面板：可收缩/展开/关闭的浮层壳，场景样式由客户端内置表提供。
 * dataList 只是塞进来的一种内容——其他场景复用本壳即可。
 */
import React, { useState } from 'react';
import { Image, StyleSheet, Text, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { t } from '../core/i18n';
import { useTheme } from './theme';

export interface SceneStyle {
  accent: string;
  icon?: string;
  compact?: boolean;
}

/** 客户端基础场景样式表：不同场景不同外观，新场景在这里加一条 */
const SCENE_STYLES: Record<string, SceneStyle> = {
  deals: { accent: '#ff8c42' }, // 好价：暖橙
};
/** 默认样式：scene 缺失或未登记时回退，保证不出现裸面板 */
const DEFAULT_STYLE: SceneStyle = { accent: '#5b8cff' };

/** 场景样式解析：白名单样式表 + 默认回退 + payload.style 覆盖 */
export function resolveSceneStyle(scene?: string, style?: { accent?: string; icon?: string; compact?: boolean }): SceneStyle {
  const base = (scene && SCENE_STYLES[scene]) || DEFAULT_STYLE;
  if (!style) return { ...base };
  return {
    accent: style.accent ?? base.accent,
    icon: style.icon ?? base.icon,
    compact: style.compact ?? base.compact,
  };
}

interface Props {
  scene?: string;
  /** 场景自定义样式（白名单字段覆盖） */
  style?: { accent?: string; icon?: string; compact?: boolean };
  /** 标题：服务端 skill 正文传的 skillName；不传则显示「数据列表」 */
  title?: string;
  onClose: () => void;
  children: React.ReactNode;
}

export function SidePanel({ scene, style, title, onClose, children, inline = false, noCollapse = false, onToggleCollapse }: Props & { inline?: boolean; noCollapse?: boolean; onToggleCollapse?: () => void }) {
  const { tokens: c } = useTheme();
  const resolved = resolveSceneStyle(scene, style);
  const [expanded, setExpanded] = useState(true);
  const { width, height } = useWindowDimensions();
  const landscape = width > height;

  // 不分横竖屏都在右边，尺寸与历史侧栏一致：宽=屏宽 58%(横)/38%(竖)，高=屏高 30%
  const panelW = Math.min(420, width * (landscape ? 0.58 : 0.38));
  const panelH = Math.floor(height * 0.3);

  return (
    <View style={[
      styles.panel,
      inline && styles.panelInline,
      {
        width: expanded ? panelW : 120,
        height: expanded ? panelH : 44,
        backgroundColor: c.cardBg, borderColor: c.cardBorder,
      },
    ]}>
      <View style={styles.head}>
        {/* 点标题栏收缩/展开（noCollapse 时禁用） */}
        {noCollapse ? (
          <View style={styles.headToggle}>
            {resolved.icon ? <Image source={{ uri: resolved.icon }} style={styles.headIcon} /> : null}
            <Text style={[styles.title, { color: c.text }]} numberOfLines={1}>{title ?? t('card.dataList')}</Text>
          </View>
        ) : (
          <TouchableOpacity style={styles.headToggle} onPress={() => { if (onToggleCollapse) onToggleCollapse(); else setExpanded(v => !v); }} hitSlop={{ top: 8, bottom: 8, left: 0, right: 8 }}>
            {resolved.icon ? <Image source={{ uri: resolved.icon }} style={styles.headIcon} /> : null}
            <Text style={[styles.title, { color: c.text }]} numberOfLines={1}>
              {title ?? t('card.dataList')}
            </Text>
            <View style={styles.toggleArrow}>
              <Text style={[styles.toggleArrowText, { color: c.textDim }]}>{expanded ? '▴' : '▾'}</Text>
            </View>
          </TouchableOpacity>
        )}
        {/* 与设置页背景图片删除按钮同款：红色圆形 ✕ */}
        <TouchableOpacity onPress={onClose} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} style={styles.closeBtn}>
          <Text style={styles.closeText}>✕</Text>
        </TouchableOpacity>
      </View>
      {expanded ? <View style={styles.content}>{children}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // 不分横竖屏：右侧浮层，尺寸由 JS 按屏宽/屏高计算
  panel: {
    position: 'absolute',
    right: 12,
    top: 80,
    borderRadius: 16,
    borderWidth: 1,
    padding: 10,
    zIndex: 10,
  },
  panelInline: { position: 'relative', right: undefined, top: undefined, width: '100%', height: undefined, maxHeight: '70%' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 },
  headToggle: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 },
  toggleArrow: { width: 18, height: 24, alignItems: 'center', justifyContent: 'center' },
  toggleArrowText: { fontSize: 18, lineHeight: 20, textAlign: 'center' },
  headIcon: { width: 18, height: 18, borderRadius: 4 },
  title: { flex: 1, fontSize: 13, fontWeight: '600' },
  // 与设置页 thumbClear 一致：红色圆形删除按钮
  closeBtn: { width: 24, height: 24, borderRadius: 12, backgroundColor: 'rgba(220,53,69,0.9)', alignItems: 'center', justifyContent: 'center' },
  closeText: { color: '#fff', fontSize: 13, fontWeight: '700', lineHeight: 15 },
  content: { flexShrink: 1 },
});
