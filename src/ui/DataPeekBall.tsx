/**
 * 数据小圆球：LLM 回答带出报表/列表时先显示它，不直接弹框。
 * 位于光球最右侧偏下，中间一个字概括内容；点球体打开数据详情页（与历史「查看数据详情」共用），
 * 返回后小球保留；点 × 才彻底关闭。
 */
import React, { useEffect, useRef } from 'react';
import { Animated, StyleSheet, Text, TouchableOpacity, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { t } from '../core/i18n';
import { useTheme } from './theme';

interface Props {
  isList: boolean;
  remaining: number;
  total: number;
  onPress: () => void;
  onClose: () => void;
  style?: StyleProp<ViewStyle>;
}

const RING_R = 26;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_R;

export function DataPeekBall({ isList, remaining, total, onPress, onClose, style }: Props) {
  const { tokens: c } = useTheme();
  const scale = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(scale, { toValue: 1.08, duration: 760, useNativeDriver: true }),
      Animated.timing(scale, { toValue: 1, duration: 760, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [scale]);

  return (
    <View style={[styles.wrap, style]}>
      <TouchableOpacity
        onPress={onPress}
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        accessibilityRole="button"
        accessibilityLabel={isList ? t('card.dataList') : t('card.dataReport')}
      >
        <Animated.View style={{ transform: [{ scale }] }}>
          <View style={styles.glow}>
            <Svg width={60} height={60} style={styles.ring}>
              <Circle cx={30} cy={30} r={RING_R} stroke={`rgba(${c.accentRgb},0.18)`} strokeWidth={3} fill="none" />
              <Circle
                cx={30} cy={30} r={RING_R} stroke={c.accent} strokeWidth={3} fill="none"
                strokeLinecap="round" strokeDasharray={RING_CIRCUMFERENCE}
                strokeDashoffset={RING_CIRCUMFERENCE * (1 - Math.max(0, remaining) / total)}
                transform="rotate(-90 30 30)"
              />
            </Svg>
            <View style={[styles.core, { backgroundColor: 'rgba(15,18,32,0.72)' }]}>
              <Text allowFontScaling={false} style={[styles.glyph, { color: c.accent }]}>{remaining}</Text>
              <Text allowFontScaling={false} style={[styles.kind, { color: c.accent }]}>{isList ? '列' : '图'}</Text>
            </View>
          </View>
        </Animated.View>
      </TouchableOpacity>
      <TouchableOpacity
        onPress={onClose}
        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        accessibilityRole="button"
        accessibilityLabel={t('card.reportClose')}
        style={styles.close}
      >
        <Text allowFontScaling={false} style={styles.closeText}>×</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute' },
  glow: { width: 60, height: 60, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', left: 0, top: 0 },
  core: {
    position: 'absolute', width: 44, height: 44, borderRadius: 22,
    alignItems: 'center', justifyContent: 'center',
    shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 8, elevation: 5,
  },
  glyph: { fontSize: 18, fontWeight: '700', lineHeight: 20 },
  kind: { fontSize: 9, lineHeight: 11, opacity: 0.8 },
  close: {
    position: 'absolute', top: -2, right: -2,
    width: 18, height: 18, borderRadius: 9,
    backgroundColor: 'rgba(220,53,69,0.95)',
    alignItems: 'center', justifyContent: 'center',
  },
  closeText: { color: '#fff', fontSize: 12, fontWeight: '700', lineHeight: 14 },
});
