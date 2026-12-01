/** 共享背景层：背景图片 + 纯色/微光/渐变，首页与设置页共用 */
import React from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useTheme } from './theme';
import { useBgMode, getBgImage, glowOpacity } from '../core/bgConfig';
import { m } from './metrics';

export function BackgroundLayer({ noImage = false }: { noImage?: boolean }) {
  const { tokens: c } = useTheme();
  const bgMode = useBgMode();
  const bgImage = noImage ? null : getBgImage();
  return (
    <>
      {bgImage ? <Image source={{ uri: bgImage }} style={styles.bgImageAbs} resizeMode="cover" /> : null}
      {bgMode === 'gradient' ? (
        <LinearGradient
          pointerEvents="none"
          colors={
            bgImage
              ? [`rgba(${c.accentRgb},0.18)`, `rgba(${c.accentRgb},0.06)`, 'rgba(0,0,0,0)']
              : [`rgba(${c.accentRgb},0.28)`, `rgba(${c.accentRgb},0.10)`, c.bg]
          }
          start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.bgFill}
        />
      ) : bgMode === 'glow' ? (
        <View pointerEvents="none" style={[
          styles.glow,
          { backgroundColor: c.bgTop, opacity: bgImage ? glowOpacity() * 0.5 : glowOpacity() },
        ]} />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  bgImageAbs: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: 0.28 },
  bgFill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  glow: { position: 'absolute', top: 0, left: 0, right: 0, height: 260 },
});
