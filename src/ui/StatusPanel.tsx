import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import type { VoiceEvent } from '../core/voice/types';
import { t } from '../core/i18n';

interface Props {
  phase: string;
  events: VoiceEvent[];
}

export function StatusPanel({ phase, events }: Props) {
  const recent = events.slice(-8).reverse();
  return (
    <View style={styles.card}>
      <Text style={styles.title}>{t('status.label')}: {phase}</Text>
      <ScrollView style={styles.log}>
        {recent.map((e, i) => (
          <Text key={`${e.timestamp}-${i}`} style={styles.line}>
            [{e.type}] {e.text?.slice(0, 80) ?? ''}
          </Text>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flex: 1, margin: 16, padding: 12, borderRadius: 12, backgroundColor: '#f4f6f8' },
  title: { fontSize: 15, fontWeight: '600', marginBottom: 8 },
  log: { flex: 1 },
  line: { fontSize: 12, color: '#444', marginBottom: 4 },
});
