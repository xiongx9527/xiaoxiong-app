# 架构设计

## 分层

```
UI (App.tsx / ui/*)
  ↓ 只依赖 VoiceSession 事件与按钮
Session 编排层 (core/session/VoiceSession.ts)
  ↓ 状态机：idle → wake → listening → thinking → speaking → idle
AI 扩展层 (core/ai/*)
  ↓ Skill 路由 → 工具调用 → LLM
统一接口层 (core/voice/types.ts)
  ↓ IKws / IVad / IAsr / ILlm / ITts
适配层 (core/voice/adapters/*)
  ↓ 原生模块或 HTTP API
sherpa-onnx / llama.rn / 云 API
```

**关键原则**：业务逻辑（Session / AI / UI）只依赖 `types.ts` 的接口。原生包 API 变化时只改 `adapters/`。

## 闭环时序

```
麦克风 16kHz 单声道 PCM
   │
   ├─→ KWS（常驻）──命中唤醒词──→ emit('wake')
   │
   └─→ VAD（唤醒后）──语音结束──→ ASR.transcribe()
                                      │
                                      ↓ emit('asrFinal')
                              AiHandler / Skill / Tool
                                      │
                                      ↓ LLM 流式 onToken
                              按句切分 splitIntoSentences()
                                      │
                                      ↓ TTS.enqueue() 队列播放
                                  emit('ttsStart')
                                      │
            播放期间用户说话 ──→ interrupt() ──→ emit('bargeIn')
                                      │
                              播放结束 notifySpeechDone()
```

## 打断（barge-in）

- `VoiceSession.interrupt()` 同时做三件事：`AbortController.abort()` 停 LLM、`tts.stop()` 停播报、切回 idle。
- 播报期间 `pauseMicWhileSpeaking = true` 时暂停音频馈入，避免把 TTS 合成语音识别成唤醒词或用户语音。
- 播报结束由播放器回调 `notifySpeechDone()` 恢复麦克风。

## 可组合流水线

不锁死唯一链路，支持：

| 场景 | 链路 |
| --- | --- |
| 完整助手 | KWS → VAD → ASR → LLM → TTS |
| 按键说话 | 跳过 KWS，直接 ASR → LLM → TTS |
| 实时字幕 | 只走 ASR |
| 指令回馈 | KWS → 固定 TTS，不经过 LLM |

对应入口：`session.pushToTalk()`、`session.feedAudio()`、替换 `aiHandler`。

## 为什么不用 RunAnywhere

自定义许可证：融资 < $1M 且年收入 < $1M 才免费，超过需商用许可；生产模式需 API Key 并开启用量跟踪计费。与“除 ASR/LLM/TTS 外零费用”冲突，故排除。
