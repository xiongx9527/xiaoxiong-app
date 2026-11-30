/** 中央光球：对应现有 uni_app 首页 .orb（148px 脉冲呼吸 + 96px 内核）。 */

import React, { useEffect, useRef } from 'react';
import { Animated, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useTheme } from './theme';

interface Props {
  phase: string;
  onPress: () => void;
}

export function VoiceOrb({ phase, onPress }: Props) {
  const { tokens: c } = useTheme();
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
      <Animated.View
        style={[
          styles.orb,
          {
            backgroundColor: speaking
              ? 'rgba(92,214,178,0.30)'
              : `rgba(${c.accentRgb},0.28)`,
            borderColor: speaking
              ? 'rgba(92,214,178,0.4)'
              : `rgba(${c.accentRgb},0.35)`,
          },
          { transform: [{ scale }] },
        ]}
      >
        <View style={[styles.core, { backgroundColor: c.orbCore, borderColor: c.border }]}>
          <Text style={[styles.icon, { color: c.text }]}>{speaking ? '◍' : '◉'}</Text>
        </View>
      </Animated.View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  orb: {
    width: 148, height: 148, borderRadius: 74,
    alignItems: 'center', justifyContent: 'center', borderWidth: 1,
  },
  core: {
    width: 96, height: 96, borderRadius: 48,
    alignItems: 'center', justifyContent: 'center', borderWidth: 1,
  },
  icon: { fontSize: 42 },
});
