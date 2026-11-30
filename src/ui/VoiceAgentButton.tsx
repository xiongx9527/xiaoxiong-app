/**
 * 语音按钮：长按说话（push-to-talk），点击唤醒监听。
 * 由 react-native-voice-activator 的 VoiceAgentButton 思路简化而来。
 */

import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { t } from '../core/i18n';

interface Props {
  phase: string;
  onPress: () => void;
  onLongPress?: () => void;
}

const LABEL_KEY: Record<string, string> = {
  idle: 'btn.idle',
  wake: 'btn.wake',
  listening: 'btn.listening',
  thinking: 'btn.thinking',
  speaking: 'btn.speaking',
};

export function VoiceAgentButton({ phase, onPress, onLongPress }: Props) {
  const active = phase !== 'idle';
  const label = t(LABEL_KEY[phase] ?? 'btn.idle');
  return (
    <Pressable
      style={[styles.button, active && styles.active]}
      onPress={onPress}
      onLongPress={onLongPress ?? onPress}
      accessibilityRole="button"
    >
      <Text style={styles.text}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    backgroundColor: '#2f80ed',
    borderRadius: 28,
    paddingVertical: 16,
    paddingHorizontal: 28,
    alignItems: 'center',
  },
  active: { backgroundColor: '#eb5757' },
  text: { color: '#fff', fontSize: 16, fontWeight: '600' },
});
