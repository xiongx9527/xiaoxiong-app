# 服务端协议问题清单（客户端 RN 侧实测）

> 供服务端团队修复 / 对齐协议。客户端已做兜底，但以下问题建议服务端一并修复，
> 否则换模型/升级服务端时容易再次踩坑。
>
> 端点：`wss://25946kt718.goho.co/voice/v1/ws/inference`（ASR 与 TTS 共用，靠 `task` 区分）
> 实测日期：2026-12-03
>
> ---
>
> **更新（2026-12-03）**：服务端已按本清单修复并更新 https://25946kt718.goho.co/docs/ws：
> - TTS 合成正常时推完帧后发 `task-finished`；上游无有效音频则改发 `task-failed`（不会静默结束）
> - WAV 头 RIFF/data size 现写 `0xFFFFFFFF`（流式长度未知），客户端**必须按实际 PCM 重写头**（客户端已实现）
> - 空音频走 `task-failed`；ASR 空结果走空 `result-generated` + `task-finished`
> - 2026-12-03 二次更新：文档把"一定发 task-finished"精确为"合成正常发 task-finished / 无音频发 task-failed"；客户端已按此处理（task-failed → reject → HTTP 兜底），无需改动
>
> 下方「实际行为」为修复前实测记录，供追溯；「服务端修复建议」已落实。

---

## 1. TTS WS 任务不发送 `task-finished`（高优先级）

**期望行为**：客户端发出 `finish-task` 后，服务端推完音频帧，应发送 `task-finished` 作为结束信号。

**实际行为**：
- 客户端 `run-task`(task=tts) → 服务端回 `task-started` ✓
- 客户端 `continue-task`(text) + `finish-task` → 服务端推 18 个二进制音频帧（约 11 万字节，完整音频）
- **但始终不发 `task-finished`**，等待 40s 仍无结束信号
- 对照：不发 `finish-task` 时，服务端只回 4 字节空帧，也不发 `task-finished`

**影响**：客户端若死等 `task-finished` 会超时（之前导致 30s 后丢弃音频、无播报声）。

**客户端兜底**：收到音频帧后启动 2.5s 空闲计时，无新帧即认为合成完成并写出 WAV。

**服务端修复建议**：推完音频帧后发送 `task-finished`（与 ASR 任务行为一致）。若设计上就不发，请在协议文档明确"以帧空闲/首帧WAV头为准"。

---

## 2. TTS 首帧 WAV 头长度错误（高优先级）

**期望行为**：流式音频首帧的 WAV 头中 `RIFF size` / `data size` 应反映完整音频长度，或明确只有首帧带头、后续为裸 PCM 且客户端需按实际长度重写头。

**实际行为**：
- 首帧确实带 44 字节 WAV 头（RIFF/WAVE/fmt/data, 24kHz/16bit/mono）
- 但头部声明 `data size = 8000`（约 0.17 秒），而实际拼接后 PCM 有 111364 字节（约 2.32 秒）
- 客户端若直接拼接所有帧写成文件，播放器按错误的头只读 0.17 秒 → **几乎无声**

实测首帧头 hex：
```
52494646 641f0000 57415445 666d7420 10000000 01000100 c05d0000 80bb0000 02001000 64617461 401f0000
```
其中 `data size = 0x1f40 = 8000`，实际应为 `0x1b2b4 = 111284`。

**影响**：直接拼接的 WAV 时长只有 0.17s，播报无声。

**客户端兜底**：拼接后按实际 PCM 长度重写 44 字节 WAV 头（RIFF size = 36 + pcmLen，data size = pcmLen，采样率/声道/位深从首帧头读取）。重写后 ffprobe 确认时长 0.17s → 2.32s。

**服务端修复建议**：二选一
1. 首帧 WAV 头按完整音频长度写 `RIFF size` / `data size`；或
2. 协议文档明确"首帧头仅用于携带采样率/声道/位深，长度字段无效，客户端必须按实际接收字节重写头"。

---

## 3. ASR 空结果语义未在协议中明确（中优先级）

**期望行为**：协议文档明确无语音/识别失败时的返回形态（空字符串？`asrFinal` with empty text？错误码？）。

**实际行为**：
- 网络抖动/WS 未就绪时，`finish()` 可能返回空字符串或旧连接残留
- 客户端拿到空文本后，之前未清识别状态，导致 UI 卡在「识别中…」、ASR 连接不重建

**客户端兜底**：空文本按 no-speech 处理——清识别态、发空 `asrFinal`、回听态并重建 ASR 连接。

**服务端修复建议**：在协议文档明确空结果语义；若服务端能保证"总是返回文本或明确错误码"，客户端可简化兜底。

---

## 4. TTS 可能返回空音频帧（中优先级）

**期望行为**：TTS 合成成功应返回有效音频（至少一个完整 WAV 头 + PCM 数据）；无音频时应明确报错（如 `task-failed`），而非静默返回空帧。

**实际行为**：
- 不发 `finish-task` 时，服务端只回 **4 字节空帧**，无 PCM 数据、无 `task-finished`
- 即使发了 `finish-task`，偶发情况下也可能只收到 WAV 头而无 PCM 帧

**影响**：客户端若直接写出空/仅头的 WAV，播放器无声，但流程显示为「播报完成」。

**客户端兜底**：`finishWithAudio()` 检查拼接后 PCM 长度，无音频数据则 `reject('流式 TTS 无音频数据')`，走 HTTP 兜底 / 系统 TTS 兜底 / 失败提示，不让空音频被当成成功播报。

**服务端修复建议**：空结果时发送明确错误（如 `task-failed` 带 error_message），或保证至少返回有效 PCM；协议文档说明空帧语义。

---

## 附：客户端已遵循的契约（无需服务端改）

- ASR / LLM / TTS 请求**均不传 `model` / `provider` / `voice`**，完全沿用服务端全局配置
  （硬编码模型名如 `sensevoice-small` / `deepseek-flash` 或 Edge 音色 `zh-CN-XiaoxiaoNeural`
  会让 DashScope 报 `model_not_found` 或播报失败）
- WS 优先、HTTP 兜底：ASR 的 WS 无结果才回退 HTTP 整段识别；TTS 的 WS 失败才回退 HTTP
