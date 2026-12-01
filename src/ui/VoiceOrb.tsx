/** 中央灵犀：对应现有 uni_app 首页 .orb（148px 脉冲呼吸 + 96px 内核）。 */

import React, { useEffect, useRef } from 'react';
import { Animated, Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useTheme } from './theme';
import { useOrbImage } from '../core/orbConfig';

interface Props {
  phase: string;
  onPress: () => void;
}

export function VoiceOrb({ phase, onPress }: Props) {
  const { tokens: c } = useTheme();
  const avatar = useOrbImage();
  const scale = useRef(new Animated.Value(1)).current;
  const speaking = phase === 'ttsStart' || phase === 'speaking';
  const active = phase !== 'idle' && !speaking;

  useEffect(() => {
    if (!active) {
      scale.stopAnimation();
      Animated.timing(scale, { toValue: 1, duration: 200, useNativeDriver: true }).start();
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(scale, { toValue: 1.08, duration: 1200, useNativeDriver: true }),
        Animated.timing(scale, { toValue: 1, duration: 1200, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [active, scale]);

  return (
    <TouchableOpacity onPress={onPress} accessibilityRole="button">
      <Animated.View style={[{ transform: [{ scale }] }]}>
        {avatar ? (
          <View style={[styles.avatarWrap, { borderColor: speaking ? '#5cd6b2' : c.accent }]}>
            <Image source={{ uri: avatar }} style={styles.avatar} />
          </View>
        ) : (
        /* 径向发光：多层同心圆，中心亮、边缘淡 */
        <View style={[styles.glowOuter, { backgroundColor: speaking ? 'rgba(92,214,178,0.06)' : `rgba(${c.accentRgb},0.06)` }]}>
          <View style={[styles.glowMid, { backgroundColor: speaking ? 'rgba(92,214,178,0.12)' : `rgba(${c.accentRgb},0.12)` }]}>
            <View style={[styles.glowInner, { backgroundColor: speaking ? 'rgba(92,214,178,0.20)' : `rgba(${c.accentRgb},0.20)` }]}>
              <View style={[styles.core, {
                backgroundColor: 'rgba(15,18,32,0.55)',
                borderColor: speaking ? 'rgba(92,214,178,0.5)' : 'rgba(255,255,255,0.28)',
              }]}>
                <Text allowFontScaling={false} style={[styles.icon, { color: speaking ? '#8ff0d2' : '#e8eaf6' }]}>
                  {speaking ? '◉' : '◎'}
                </Text>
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
});
