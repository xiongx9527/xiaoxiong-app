/** 设置面板：语言（中文/English）+ 主题（深色/浅色）。以 Modal 覆盖实现。 */

import React, { useEffect, useState } from 'react';
import { Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { getLocale, onLocaleChange, setLocale, t, type Locale } from '../core/i18n';
import { getThemeMode, setTheme, useTheme, type ThemeMode } from './theme';
import { THEMES } from './theme';

interface Props {
  visible: boolean;
  onClose: () => void;
}

export function SettingsSheet({ visible, onClose }: Props) {
  const { tokens } = useTheme();
  const [locale, setLoc] = useState<Locale>(getLocale());
  const [mode, setMode] = useState<ThemeMode>(getThemeMode());

  useEffect(() => onLocaleChange(() => setLoc(getLocale())), []);
  useEffect(() => { if (visible) { setLoc(getLocale()); setMode(getThemeMode()); } }, [visible]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: tokens.bg, borderColor: tokens.border }]}>
          <View style={styles.header}>
            <Text style={[styles.title, { color: tokens.text }]}>{t('settings.title')}</Text>
            <TouchableOpacity onPress={onClose}>
              <Text style={{ color: tokens.textDim }}>{t('settings.close')}</Text>
            </TouchableOpacity>
          </View>

          <Text style={[styles.label, { color: tokens.textDim }]}>{t('settings.language')}</Text>
          <View style={styles.row}>
            {(['zh-CN', 'en-US'] as Locale[]).map(l => (
              <TouchableOpacity
                key={l}
                onPress={() => { void setLocale(l).catch(() => undefined); }}
                style={[styles.chip, { borderColor: tokens.border, backgroundColor: locale === l ? tokens.accent : 'transparent' }]}
              >
                <Text style={{ color: locale === l ? '#fff' : tokens.textDim }}>
                  {l === 'zh-CN' ? t('settings.langZh') : t('settings.langEn')}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={[styles.label, { color: tokens.textDim }]}>{t('settings.theme')}</Text>
          <View style={styles.row}>
            {(['dark', 'light'] as ThemeMode[]).map(m => (
              <TouchableOpacity
                key={m}
                onPress={() => { void setTheme(m).catch(() => undefined); }}
                style={[styles.chip, { borderColor: tokens.border, backgroundColor: mode === m ? tokens.accent : 'transparent' }]}
              >
                <Text style={{ color: mode === m ? '#fff' : tokens.textDim }}>
                  {m === 'dark' ? t('settings.themeDark') : t('settings.themeLight')}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={[styles.footnote, { color: tokens.textMuted }]}>{t('settings.hint')}</Text>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, borderWidth: 1, padding: 20, gap: 12 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  title: { fontSize: 18, fontWeight: '700' },
  label: { fontSize: 12, marginTop: 8 },
  row: { flexDirection: 'row', gap: 10 },
  chip: { paddingVertical: 8, paddingHorizontal: 16, borderRadius: 999, borderWidth: 1 },
  footnote: { fontSize: 11, marginTop: 12, textAlign: 'center' },
});
