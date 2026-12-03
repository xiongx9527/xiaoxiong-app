/** 中央灵犀：对应现有 uni_app 首页 .orb（148px 脉冲呼吸 + 96px 内核）。 */

import React, { useEffect, useRef, useState } from 'react';
import { Animated, Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useTheme } from './theme';
import { useOrbImage } from '../core/orbConfig';

interface Props {
  phase: string;
  onPress: () => void;
  /** 识别中：显示声波跳动反馈 */
  recognizing?: boolean;
  /** 识别子状态：collecting（采集中，声波）/ recognizing（ASR识别中，图标） */
  asrSubState?: string;
  /** 草稿区正在显示识别文字：有字就必须是识别中图标，跟文字同一帧变化 */
  drafting?: boolean;
  /** 调试：上报当前实际渲染的 stage */
  onStage?: (s: string) => void;
  /** 正在回答（LLM 吐字） */
  answering?: boolean;
  /** 正在播报（TTS 出声） */
  speakingNow?: boolean;
}

/** 采集中：和播报一样的声波条，但整体旋转 90° 横躺——形状相同、方向相反（进 vs 出） */
function SoundWave({ color }: { color: string }) {
  const bars = useRef(Array.from({ length: 5 }, () => new Animated.Value(0.3))).current;
  useEffect(() => {
    const loops = bars.map((v, i) => Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 1, duration: 360 + i * 70, useNativeDriver: true }),
        Animated.timing(v, { toValue: 0.3, duration: 360 + i * 70, useNativeDriver: true }),
      ]),
    ));
    loops.forEach(l => l.start());
    return () => loops.forEach(l => l.stop());
  }, [bars]);
  return (
    <View style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', width: 40, height: 32, gap: 4, transform: [{ rotate: '90deg' }] }}>
        {bars.map((v, i) => (
          <Animated.View
            key={i}
            style={{ width: 4, height: 32, borderRadius: 2, backgroundColor: color, transform: [{ scaleY: v }] }}
          />
        ))}
      </View>
    </View>
  );
}

/** 思考中：三个点依次明暗流动 */
function ThinkingDots({ color }: { color: string }) {
  const dots = useRef([0, 1, 2].map(() => new Animated.Value(0.3))).current;
  useEffect(() => {
    const loops = dots.map((d, i) => Animated.loop(
      Animated.sequence([
        Animated.timing(d, { toValue: 1, duration: 400, delay: i * 160, useNativeDriver: true }),
        Animated.timing(d, { toValue: 0.3, duration: 400, useNativeDriver: true }),
      ]),
    ));
    loops.forEach(l => l.start());
    return () => loops.forEach(l => l.stop());
  }, [dots]);
  return (
    <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center' }}>
      {dots.map((d, i) => (
        <Animated.View key={i} style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: color, opacity: d }} />
      ))}
    </View>
  );
}

/** 回答/播报：竖条频谱（声音输出），区别于采集的横向波浪 */
function AnswerRipple({ color }: { color: string }) {
  const bars = useRef([0, 1, 2, 3, 4, 5].map(() => new Animated.Value(0.3))).current;
  useEffect(() => {
    const loops = bars.map((v, i) => Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 1, duration: 360 + i * 70, useNativeDriver: true }),
        Animated.timing(v, { toValue: 0.3, duration: 360 + i * 70, useNativeDriver: true }),
      ]),
    ));
    loops.forEach(l => l.start());
    return () => loops.forEach(l => l.stop());
  }, [bars]);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', height: 44, gap: 4 }}>
      {bars.map((v, i) => (
        <Animated.View
          key={i}
          style={{ width: 4, height: 32, borderRadius: 2, backgroundColor: color, transform: [{ scaleY: v }] }}
        />
      ))}
    </View>
  );
}

/** 识别进度环：12 段圆点围成圈，随时间逐段点亮；画满后整体呼吸，表示仍在识别 */
const RING_SEGMENTS = 12;
function RecognizingIcon({ color }: { color: string }) {
  // 首帧就点亮 3 段：进入识别态立刻能看出是进度环，不从空白开始
  const [progress, setProgress] = useState(3);
  const pulse = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    setProgress(3);
    const t = setInterval(() => setProgress(p => Math.min(RING_SEGMENTS, p + 1)), 40);
    return () => clearInterval(t);
  }, []);
  // 画满后呼吸：识别还在进行时图标持续有动静，不会看起来卡住
  useEffect(() => {
    if (progress < RING_SEGMENTS) { pulse.setValue(1); return; }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 0.45, duration: 620, useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 1, duration: 620, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [progress, pulse]);
  return (
    <Animated.View style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center', opacity: pulse }}>
      {Array.from({ length: RING_SEGMENTS }).map((_, i) => {
        const angle = (i / RING_SEGMENTS) * 360 - 90;
        const rad = (angle * Math.PI) / 180;
        const r = 19;
        const on = i < progress;
        return (
          <View
            key={i}
            style={{
              position: 'absolute',
              width: 5, height: 5, borderRadius: 2.5,
              backgroundColor: on ? color : 'rgba(255,255,255,0.18)',
              left: 24 + r * Math.cos(rad) - 2.5,
              top: 24 + r * Math.sin(rad) - 2.5,
            }}
          />
        );
      })}
      <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: color, opacity: 0.8 }} />
    </Animated.View>
  );
}

export function VoiceOrb({ phase, onPress, asrSubState, drafting, answering, speakingNow, onStage }: Props) {
  const { tokens: c } = useTheme();
  const avatar = useOrbImage();
  const scale = useRef(new Animated.Value(1)).current;
  const rotate = useRef(new Animated.Value(0)).current;

  // 阶段判定：识别文字 / asrSubState 单一数据源，文字和图标永远同源同帧
  type Stage = 'idle' | 'done' | 'listening' | 'collecting' | 'recognizing' | 'thinking' | 'answering' | 'speaking';
  const stage: Stage = (drafting || asrSubState === 'recognizing') ? 'recognizing'
    : phase === 'preparing' ? 'recognizing' // 准备中也用识别中进度环
    : speakingNow ? 'speaking'
    : answering ? 'answering'
    : (phase === 'thinking' || phase === 'llmStart') ? 'thinking'
    : (phase === 'listening' || phase === 'wake') ? 'collecting'
    : phase === 'done' ? 'done'
    : 'idle';

  const speaking = stage === 'speaking' || stage === 'answering';
  // 声波条 = 正在采集/听（播报完回听态、唤醒后待用户说话）；ASR识别中/回答/播报用各自图标
  const showWave = stage === 'collecting';

  useEffect(() => { onStage?.(stage); }, [stage, onStage]);

  // 每个阶段一个动画效果
  useEffect(() => {
    scale.stopAnimation();
    rotate.stopAnimation();
    let anim: Animated.CompositeAnimation | null = null;
    if (stage === 'idle') {
      Animated.timing(scale, { toValue: 1, duration: 200, useNativeDriver: true }).start();
      rotate.setValue(0);
    } else {
      // 思考/听/播报统一用呼吸，不再让整个光球旋转（旋转的圈不好看）
      const { up, dur } = stage === 'answering' ? { up: 1.12, dur: 500 }
        : stage === 'speaking' ? { up: 1.07, dur: 700 }
        : stage === 'thinking' ? { up: 1.06, dur: 900 }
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
                  <SoundWave color={c.accent} />
                ) : stage === 'thinking' ? (
                  <ThinkingDots color={c.accent} />
                ) : stage === 'recognizing' ? (
                  <RecognizingIcon color={c.accent} />
                ) : speaking ? (
                  <AnswerRipple color={c.speaking} />
                ) : stage === 'done' ? (
                  /* 完成：实心球，和待机的空心圆圈 ◎ 区分 */
                  <View style={[styles.doneBall, { backgroundColor: c.accent }]} />
                ) : (
                  <Text allowFontScaling={false} style={[styles.icon, { color: c.text }]}>◎</Text>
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
  doneBall: { width: 30, height: 30, borderRadius: 15 },
  waveRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', height: 44, gap: 4 },
  waveBar: { width: 4, height: 36, borderRadius: 2 },
});
