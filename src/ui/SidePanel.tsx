/**
 * 通用侧边面板：可收缩/展开/关闭的浮层壳，场景样式由客户端内置表提供。
 * dataList 只是塞进来的一种内容——其他场景复用本壳即可。
 */
import React, { useState } from 'react';
import { Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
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
/** 场景显示名（仅标识，与样式无关）：面板标题显示「好价推荐」而不是 deals */
const SCENE_LABELS: Record<string, string> = {
  deals: '好价推荐',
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
  /** 标题；缺省显示 scene 映射的中文名（如 deals→好价推荐），再缺省「数据列表」 */
  title?: string;
  onClose: () => void;
  children: React.ReactNode;
}

export function SidePanel({ scene, style, title, onClose, children }: Props) {
  const { tokens: c } = useTheme();
  const resolved = resolveSceneStyle(scene, style);
  const [expanded, setExpanded] = useState(true);

  return (
    <View style={[styles.panel, { backgroundColor: c.cardBg, borderColor: c.cardBorder }, !expanded && styles.panelCollapsed]}>
      <View style={styles.head}>
        {/* 点标题栏收缩/展开 */}
        <TouchableOpacity style={styles.headToggle} onPress={() => setExpanded(v => !v)} hitSlop={{ top: 8, bottom: 8, left: 0, right: 8 }}>
          {resolved.icon ? <Image source={{ uri: resolved.icon }} style={styles.headIcon} /> : null}
          <Text style={[styles.title, { color: c.text }]} numberOfLines={1}>
            {title ?? (scene && SCENE_LABELS[scene]) ?? t('card.dataList')}
          </Text>
          <Text style={{ color: c.textDim, fontSize: 12 }}>{expanded ? '▴' : '▾'}</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={onClose} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
          <Text style={{ color: c.textDim, fontSize: 18, lineHeight: 20 }}>×</Text>
        </TouchableOpacity>
      </View>
      {expanded ? <View style={styles.content}>{children}</View> : null}
    </View>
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
  panelCollapsed: { width: 190, maxHeight: undefined },
  head: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 },
  headToggle: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 },
  headIcon: { width: 18, height: 18, borderRadius: 4 },
  title: { flex: 1, fontSize: 13, fontWeight: '600' },
  content: { flexShrink: 1 },
});
