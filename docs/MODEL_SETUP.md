# 模型配置

## 分发策略

| 模型 | 位置 | 理由 |
| --- | --- | --- |
| KWS | 常驻包内（Android `assets/models/kws`，iOS App bundle） | 约 3.3MB，必须唤醒即可用 |
| VAD | 常驻包内（可选，sherpa-onnx 内置） | 极小 |
| ASR | 首次使用时下载到本地目录 | Whisper/SenseVoice 可达数十 MB |
| TTS | 首次使用时下载 | VITS/Kokoro/Matcha 模型较大 |
| LLM | 首次使用时下载 | GGUF Q4_K_M 通常数百 MB ~ 数 GB |

路径解析统一走 `src/core/voice/modelPaths.ts#resolveModelPath(kind, name?)`，业务侧不拼平台路径。

## 按需下载流程（待实现 ModelProvider）

```
1. 检查本地缓存是否存在且校验通过 → 有则直接用绝对路径返回
2. 无则按模型注册表里的 URL 下载到 Documents/Files 目录
3. 校验（sha256 / 文件大小）
4. 返回绝对路径给对应适配器
```

`src/core/voice/types.ts` 中已预留 `ModelProvider` 思路（见 README 目录说明）；当前骨架未包含下载器实现。

## 推荐模型

### KWS
- sherpa-onnx zipformer KWS：约 3.3MB，支持自定义唤醒词，CPU 实时
- openWakeWord：约 100KB，MIT/Apache-2.0，可配 Silero VAD 降误唤醒

### ASR
- 中英混合、追求精度：Whisper tiny / SenseVoice
- 流式低延迟：Zipformer 流式（约 960ms 分片）
- 极轻量英文：Moonshine tiny

### LLM（端侧）
- GGUF Q4_K_M 或 Q5 量化
- iOS：Metal 加速，可设 `n_gpu_layers = 99`
- Android：RAM ≤ 4GB 时 `n_gpu_layers = 0`；中高端骁龙可试 1–10 层 OpenCL offload，需实测稳定性

### TTS
- VITS / Kokoro / Matcha（sherpa-onnx）
- 中文可试 `vits-melo-tts-zh_en`

## 原生集成注意

- Android：Gradle 自动拉取预编译 `.so` 和 JNI 库
- iOS：`cd ios && pod install`，podspec 下载 XCFramework（约 80MB）
- Expo：必须先 `expo prebuild` 进入 bare workflow，Expo Go 不支持原生模块
