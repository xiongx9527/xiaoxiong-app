# 真机播放器注入

App 启动时 `installPlayers()` 一次性把原生播放器接到三条通道：

| 注入点 | 实现 | 用途 |
| --- | --- | --- |
| `setRemoteTtsPlayer` | expo-av `Audio.Sound` | 远程 TTS 合成音频（URL/blob URI） |
| `setSoothePlayer` | expo-av `Audio.Sound` | 本地静态安抚 MP3（Metro 资源 ID） |
| `setSystemTtsImpl` | expo-speech | 系统 TTS（OS 自带，不依赖网络，主 TTS 故障兜底） |
| `setAudioSessionImpl` | expo-av `Audio.setAudioModeAsync` | 录音/播放音频焦点切换 |

代码：`src/core/audio/playerSetup.ts`，在 `App.tsx` 的 `useEffect` 启动时调用；卸载时 `stopPlayback()` 释放资源。

## 播报降级链（不看屏幕也能感知）

1. 主 TTS（远程 API / sherpa-onnx）
2. 系统 TTS（expo-speech，OS 自带）
3. 静态 MP3（assets/sounds/ 本地打包，最可靠）
4. UI 文字

TTS 自身故障时，安抚不再依赖 TTS，走 2/3/4。

## 真机运行前提

1. `npm install` 后需 allow 原生包安装脚本（沙箱策略默认阻止）：
   ```bash
   npm install-scripts approve @siteed/sherpa-onnx.rn llama.rn nodejs-mobile-react-native
   ```
2. bare RN 项目需 `pod install`（iOS）与 Gradle 链接原生模块（Android）。
3. 麦克风权限：KWS/VAD 需要录音权限，需在原生配置中声明。

## 验证结果

- type-check 通过
- Android / iOS bundle 均构建成功（1.2MB，含 12 个 MP3 资源）
