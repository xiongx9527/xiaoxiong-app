# 架构设计

## 概览

App 是 **React Native 单 JS 上下文**：没有嵌入式 Node.js 网关，也没有跨线程 IPC。AI 编排、工具 / MCP / Skill 调用、持久化全部在 RN 侧完成，只有原生音频能力通过适配层访问。

```
RN 主线程（唯一 JS 上下文）
  ├─ UI                    App.tsx / VoiceOrb / SettingsSheet / HistoryDrawer / DataReportPanel
  ├─ VoiceSession          会话状态机：音频编排 + 事件分发（唯一阶段权威）
  ├─ RnAiHandler           AgentScope Agent + RnChatModel + Toolkit
  ├─ tools / auth         本地工具、MCP 工具、远程 Skill、OAuth
  └─ sqliteBridge         expo-sqlite 持久化
原生适配层
  src/core/voice/adapters  KWS / VAD / ASR / TTS
  src/core/audio           麦克风采集、音频会话、播放器
```

## 分层目录

```
src/core/
├── ai/          RnAiHandler（Agent 编排）、RnChatModel（XHR 直连 LLM）
├── session/     VoiceSession 状态机、idleExit、textFilter、wakeConfig
├── tools/       local toolkit、MCP client/transport、远程 Skill、dataReport/dataList/openLink
├── auth/        OAuth PKCE 授权与令牌
├── voice/       adapters（KWS/VAD/ASR/TTS）、types、modelPaths
├── audio/       micStream、audioSession、playerSetup、sootheSounds、aec3
├── storage/     sqliteBridge（expo-sqlite）
├── report/      chartModel（报表数据模型，纯函数）
├── factory.ts   按配置组装组件
└── i18n/        中英文文案
```

历史说明：早期尝试过 `nodejs-mobile-react-native` 嵌入式网关（IPC + Node 侧 AgentScope/SQLite）。该方案已移除——原生集成重、与新版 RN 兼容性差，且 RN 侧已能直接用 AgentScope。相关目录 `nodejs-assets/` 和文档 `NODEJS_MOBILE.md` 均已删除，不要再加回。

## 完整闭环（边生成边合成）

```
[KWS 唤醒] → [VAD 切段] → [ASR 识别]
                            ↓ 文本
                   RnAiHandler / Agent.replyStream()
                            │ 流式 token
                            ├─ 按句回调 onSentence → 立即 TTS 合成播放
                            └─ 工具调用（Toolkit）→ 报表/列表/打开链接/OAuth
                            ↓
                   [TTS 播报] → 结束 → 回听态；播报中说话 → 插话入队
```

切句在 RN 侧（`splitEndSentences`），与 LLM 生成紧耦合；合成/播报在原生侧。每生成一句就播，无需攒完整回复。

## AI 编排（src/core/ai）

- `RnAiHandler`：用 AgentScope 真正的 `Agent.replyStream()`，系统提示 + 多轮 context + `Toolkit`（本地工具 + MCP 工具）都由 Agent 管理；收到 `TEXT_BLOCK_DELTA` 增量文本，按句回调 `onSentence`。
- `RnChatModel`：继承 AgentScope `ChatModelBase`，用 XHR 直连 LLM API，绕开 SDK 自带的 openai / ReadableStream 依赖（RN 不支持）。超时/中断时从 `responseText` 和行缓冲抢救未解析数据，避免丢字。
- Skill 渐进披露：启动时预热远程清单（`skill://` MCP resources，REST 回退），按用户问题匹配后才拉正文注入 systemPrompt；`resources/list_changed` 时清缓存。

## 工具、MCP 与 Skill

- 本地工具（`src/core/tools/index.ts` 的 `createLocalToolkit`）：定位、时间、`show_data_report`、`show_data_list`、`open_link`、`read_skill`、OAuth 登录。
- 远程 MCP 工具：`mcpTool.ts` / `mcpTransport.ts` 支持 SSE 与 Streamable HTTP，工具以 `mcp__` 前缀注册进 Toolkit。
- `show_data_report`：LLM 传 columns/rows/chartType，客户端 emit `dataReport`，`DataReportPanel` 在光球下方渲染 column/bar/line 自绘图表。
- `show_data_list`：好价等侧边列表，条目可打开/复制链接，title 由 skill 动态传入。
- `open_link`：LLM 反问确认、用户同意后才 App 内 WebView 打开。

## 语音链路

- KWS 本地唤醒词「你好小熊」（sherpa-onnx，模型 3.3MB）；VAD 切段（Silero）；ASR / TTS 走 API 或本地模型。
- ASR / TTS 的 WS 均为 duplex 长连接复用：新 `task_id` 连发任务，按 header 回传的 task_id 做迟到隔离；WS 失败才走 HTTP 兜底。
- VoiceSession 的 `phase` 是唯一阶段权威：`preparing | idle | wake | listening | thinking | answering | done`；插话成功后入队，主流程空闲时出栈。

## 持久化

RN 侧直接用 `expo-sqlite`（`src/core/storage/sqliteBridge.ts`），数据落设备文件系统，重启/更新不丢。历史对话的报表/列表 payload 随 assistant 消息一起落库。详见 `SQLITE_PERSISTENCE.md`。
