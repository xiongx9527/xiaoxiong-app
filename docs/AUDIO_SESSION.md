# 音频会话管理（可选增强项）

## 状态

`@rn-media/audio-session` 属于开源项目 `afkcodes/timbre`（aka rn-media），目前 **v0.1 pre-release，未发布到 npm**（README 原文："nothing is on npm yet"），只能从源码 workspace 消费。

因此本项目把音频会话管理定为 **MVP 之后的增强项**，不阻塞主闭环。

## 当前行为

`src/core/audio/audioSession.ts` 提供：
- `configureAudioSession(opts)` — 录音/播放类别切换（record / playAndRecord / playback）
- `releaseAudioSession()` — 会话结束释放焦点
- `onAudioInterrupted(cb)` — 监听系统/其它 App 抢占焦点（来电等），回调触发 `VoiceSession.interrupt()`

**未接入原生包时全部降级为空操作**：`configureAudioSession` 返回 `false`，`onAudioInterrupted` 返回空函数。主闭环（唤醒→ASR→LLM→TTS→打断）照常工作。

`VoiceSession` 已在这些节点调用音频会话接口：
- `beginListening()` → 录音类别
- 进入 speaking → 播放类别
- `interrupt()` / `notifySpeechDone()` / `stop()` → 释放

## 接入方式（主闭环稳定后）

1. 从源码 workspace 引入（激进）：
   - clone `afkcodes/timbre`，把 `packages/audio-session` link 进项目；
   - 或等待其发布到 npm 后 `npm install @rn-media/audio-session`。
2. 代码里 `load()` 会自动找到 `@rn-media/audio-session`，无需改调用点。

## speech 策略

按约定用「暂停而非 Duck」：`configureAudioSession({ category: 'playback', mixWithOthers: false })`。这样 TTS 播报时背景音乐暂停，不被压低后混入识别。

## 临时替代（如需来电打断）

MVP 阶段可先用已有 RN 音频库（如 `react-native-track-player` 的音频焦点回调）做一层薄封装，替换 `audioSession.ts` 的 `load()` 实现即可，业务层调用不变。
