/**
 * 双头范围滑块：整条轨道一个 PanResponder，按下时选最近的手柄，拖动只更新该手柄。
 * 始终保证 lower < upper（至少差一个 step）。
 *
 * 关键点（修「很难拖动」）：
 * 1. PanResponder 只创建一次（空依赖），不再每次渲染重建导致手势状态被重置；
 * 2. 用 locationX（相对组件坐标），不依赖 measureInWindow 的异步坐标换算；
 * 3. 整条轨道 56px 高都是热区，手柄 28px 视觉，触摸不受手柄大小限制。
 */
import React, { useMemo, useRef, useState } from 'react';
import { PanResponder, StyleSheet, View } from 'react-native';

interface Props {
  min: number;
  max: number;
  lower: number;
  upper: number;
  step?: number;
  lowerColor?: string;
  upperColor?: string;
  activeColor?: string;
  trackColor?: string;
  onLowerChange: (v: number) => void;
  onUpperChange: (v: number) => void;
}

type Which = 'lower' | 'upper';

export function RangeSlider({
  min, max, lower, upper, step = 100,
  lowerColor = '#5b8cff', upperColor = '#ff8c42',
  activeColor = '#5b8cff', trackColor = 'rgba(255,255,255,0.15)',
  onLowerChange, onUpperChange,
}: Props) {
  const [width, setWidth] = useState(1);
  const span = max - min || 1;
  const ratio = (v: number) => Math.max(0, Math.min(1, (v - min) / span));

  // 拖拽中活动的手柄；用 ref 避免重建 responder
  const activeRef = useRef<Which | null>(null);

  // 每次渲染更新最新值；PanResponder 的回调读这里，所以 responder 可以只创建一次
  const latest = useRef({ min, max, span, step, lower, upper, width, onLowerChange, onUpperChange });
  latest.current = { min, max, span, step, lower, upper, width, onLowerChange, onUpperChange };

  const apply = (which: Which, locationX: number) => {
    const s = latest.current;
    const x = Math.max(0, Math.min(s.width, locationX));
    const raw = s.min + (x / s.width) * s.span;
    const snapped = Math.round(raw / s.step) * s.step;
    if (which === 'lower') {
      s.onLowerChange(Math.min(Math.max(snapped, s.min), s.upper - s.step));
    } else {
      s.onUpperChange(Math.max(Math.min(snapped, s.max), s.lower + s.step));
    }
  };

  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: e => {
      const lx = e.nativeEvent.locationX;
      const s = latest.current;
      const lowerX = ((s.lower - s.min) / s.span) * s.width;
      const upperX = ((s.upper - s.min) / s.span) * s.width;
      activeRef.current = Math.abs(lx - lowerX) <= Math.abs(lx - upperX) ? 'lower' : 'upper';
      apply(activeRef.current, lx);
    },
    onPanResponderMove: e => {
      if (activeRef.current) apply(activeRef.current, e.nativeEvent.locationX);
    },
    onPanResponderRelease: () => { activeRef.current = null; },
    onPanResponderTerminate: () => { activeRef.current = null; },
  }), []);

  return (
    <View
      style={styles.wrap}
      onLayout={e => setWidth(Math.max(1, e.nativeEvent.layout.width))}
      {...pan.panHandlers}
    >
      <View style={[styles.trackBg, { backgroundColor: trackColor }]}>
        <View style={[styles.trackFill, {
          left: `${ratio(lower) * 100}%`,
          width: `${(ratio(upper) - ratio(lower)) * 100}%`,
          backgroundColor: activeColor,
        }]} />
      </View>
      <View style={[styles.thumb, { left: `${ratio(lower) * 100}%`, backgroundColor: lowerColor }]} />
      <View style={[styles.thumb, { left: `${ratio(upper) * 100}%`, backgroundColor: upperColor }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { height: 56, justifyContent: 'center' },
  trackBg: { height: 6, borderRadius: 3 },
  trackFill: { position: 'absolute', top: 0, bottom: 0, borderRadius: 3 },
  thumb: {
    position: 'absolute', width: 28, height: 28, borderRadius: 14,
    marginLeft: -14, borderWidth: 3, borderColor: '#fff',
  },
});
