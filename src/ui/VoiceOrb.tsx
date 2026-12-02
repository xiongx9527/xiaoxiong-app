/** 中央灵犀：对应现有 uni_app 首页 .orb（148px 脉冲呼吸 + 96px 内核）。 */

import React, { useEffect, useRef } from 'react';
import { Animated, Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useTheme } from './theme';
import { useOrbImage } from '../core/orbConfig';

interface Props {
  phase: string;
  onPress: () => void;
  /** 识别中：显示声波跳动反馈 */
  recognizing?: boolean;
  /** 正在回答（LLM 吐字） */
  answering?: boolean;
  /** 正在播报（TTS 出声） */
  speakingNow?: boolean;
}

/** 声波条：识别中时交替跳动，给用户「正在听」的明确反馈 */
function SoundWave({ color }: { color: string }) {
  const bars = useRef([0, 1, 2, 3, 4].map(() => new Animated.Value(0.3))).current;
  useEffect(() => {
    const loops = bars.map((bar, i) => Animated.loop(
      Animated.sequence([
        Animated.timing(bar, { toValue: 1, duration: 300 + i * 60, useNativeDriver: true }),
        Animated.timing(bar, { toValue: 0.3, duration: 300 + i * 60, useNativeDriver: true }),
      ]),
    ));
    loops.forEach(l => l.start());
    return () => loops.forEach(l => l.stop());
  }, [bars]);
  return (
    <View style={styles.waveRow}>
      {bars.map((bar, i) => (
        <Animated.View key={i} style={[styles.waveBar, { backgroundColor: color, transform: [{ scaleY: bar }] }]} />
      ))}
    </View>
  );
}

export function VoiceOrb({ phase, onPress, recognizing, answering, speakingNow }: Props) {
  const { tokens: c } = useTheme();
  const avatar = useOrbImage();
  const scale = useRef(new Animated.Value(1)).current;
  const rotate = useRef(new Animated.Value(0)).current;

  // 阶段判定：独立 state 优先，回退到 phase
  type Stage = 'idle' | 'listening' | 'recognizing' | 'thinking' | 'answering' | 'speaking';
  const stage: Stage = speakingNow ? 'speaking'
    : answering ? 'answering'
    : (recognizing && phase === 'listening') ? 'recognizing'
    : (phase === 'thinking' || phase === 'llmStart') ? 'thinking'
    : (phase === 'listening' || phase === 'wake') ? 'listening'
    : 'idle';

  const speaking = stage === 'speaking' || stage === 'answering';
  const showWave = stage === 'recognizing';

  // 每个阶段一个动画效果
  useEffect(() => {
    scale.stopAnimation();
    rotate.stopAnimation();
    let anim: Animated.CompositeAnimation | null = null;
    if (stage === 'idle') {
      Animated.timing(scale, { toValue: 1, duration: 200, useNativeDriver: true }).start();
      rotate.setValue(0);
    } else if (stage === 'thinking') {
      // 思考中：缓慢旋转
      scale.setValue(1);
      rotate.setValue(0);
      anim = Animated.loop(Animated.timing(rotate, { toValue: 1, duration: 3200, useNativeDriver: true }));
    } else {
      // listening 慢呼吸 / answering 快脉冲 / speaking 中速呼吸 / recognizing 呼吸
      const { up, dur } = stage === 'answering' ? { up: 1.12, dur: 500 }
        : stage === 'speaking' ? { up: 1.07, dur: 700 }
        : { up: 1.08, dur: 1200 };
      rotate.setValue(0);
      anim = Animated.loop(Animated.sequence([
        Animated.timing(scale, { toValue: up, duration: dur, useNativeDriver: true }),
        Animated.timing(scale, { toValue: 1, duration: dur, useNativeDriver: true }),
      ]));
    }
    anim?.start();
    return () => { anim?.stop(); };
  }, [stage, scale, rotate]);

  const spin = rotate.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });

  return (
    <TouchableOpacity onPress={onPress} accessibilityRole="button">
      <Animated.View style={[{ transform: [{ scale }, { rotate: spin }] }]}>
        {avatar ? (
          <View style={[styles.avatarWrap, { borderColor: c.speaking }]}>
            <Image source={{ uri: avatar }} style={styles.avatar} />
          </View>
        ) : (
        /* 径向发光：多层同心圆，中心亮、边缘淡 */
        <View style={[styles.glowOuter, { backgroundColor: `rgba(${c.accentRgb},0.06)` }]}>
          <View style={[styles.glowMid, { backgroundColor: `rgba(${c.accentRgb},0.12)` }]}>
            <View style={[styles.glowInner, { backgroundColor: `rgba(${c.accentRgb},0.20)` }]}>
              <View style={[styles.core, {
                backgroundColor: 'rgba(15,18,32,0.55)',
                borderColor: speaking ? `rgba(${c.accentRgb},0.5)` : 'rgba(255,255,255,0.28)',
              }]}>
                {showWave ? (
                  <SoundWave color={speaking ? c.speaking : c.text} />
                ) : (
                  <Text allowFontScaling={false} style={[styles.icon, { color: speaking ? c.speaking : c.text }]}>
                    {stage === 'thinking' ? '⟳' : speaking ? '◉' : '◎'}
                  </Text>
                )}
              </View>
            </View>
          </View>
        </View>
        )}
      </Animated.View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  avatarWrap: { width: 148, height: 148, borderRadius: 74, borderWidth: 3, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  avatar: { width: 148, height: 148, borderRadius: 74 },
  glowOuter: {
    width: 148, height: 148, borderRadius: 74,
    alignItems: 'center', justifyContent: 'center',
  },
  glowMid: {
    width: 126, height: 126, borderRadius: 63,
    alignItems: 'center', justifyContent: 'center',
  },
  glowInner: {
    width: 108, height: 108, borderRadius: 54,
    alignItems: 'center', justifyContent: 'center',
  },
  core: {
    width: 92, height: 92, borderRadius: 46,
    alignItems: 'center', justifyContent: 'center', borderWidth: 1,
  },
  icon: { fontSize: 42 },
  waveRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', height: 44, gap: 4 },
  waveBar: { width: 4, height: 36, borderRadius: 2 },
});
