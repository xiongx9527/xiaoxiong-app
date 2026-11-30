# 架构设计

## 职责边界（nodejs-mobile 全包编排）

```
RN 主线程（原生能力 + UI）
  记忆体：麦克风 PCM 采集、KWS/VAD（本地原生推理）、TTS 播放、UI、音频会话
  IPC channel ↓ ↑
嵌入式 Node.js 网关（nodejs-mobile 独立 JS 线程）
  纯 JS/TS 业务编排：AgentScope Agent + MCP + 本地/远程 Skill + 工具 + 远程 API + SQLite
```

**原则**：
- 原生能力（KWS/VAD/ASR/TTS 推理、麦克风、播放、音频会话）→ RN 侧 `src/core/voice/adapters`
- 远程 API（LLM/ASR/TTS 云调用）、MCP、Skill/工具编排、持久化 → 网关 `nodejs-assets/nodejs-project`
- 两侧通过 IPC 消息通信，不共享内存，消息必须可序列化

## 完整闭环（边生成边合成）

```
[KWS 唤醒] → [VAD 切段] → [ASR]
                            ↓ 文本经 IPC ai.request
                   网关 AgentScope Agent
                            │ 流式 token
                            ├─ ai.token → RN 更新 UI
                            └─ ai.sentence（网关按句切分）→ RN 立即调原生 TTS 合成播放
                            ↓
                   [TTS 播报] → 结束 → 回到待唤醒；播报中说话 → barge-in
```

**关键：切句在网关**（与 LLM 生成紧耦合），**合成/播放在 RN**（原生 TTS）。网关每生成一句就发 `ai.sentence`,RN 收到即播,无需攒完整回复——这就是"边生成边合成/播报"。

**IPC 频率优化（性能优先）**：
- 默认**按句订阅**：网关只发 `ai.sentence`（每句一条,频率低）；`ai.token`（逐字）默认不发,RN 也忽略。
- 逐字消息**按需开启**：配置 `streamTokens: true` 时,网关额外发 `ai.token`,RN 用于逐字动画/调试。500 字回复从 500 条消息降为几句,显著降低 IPC 开销。

## 远程 API 的性能约束

远程 TTS 音频**不通过 IPC 回传 base64**（消息体积 ×1.33、跨线程拷贝、内存峰值高、低端 Android OOM 风险）。网关 `apiService.ttsSynthesize` 返回：
- `kind:'url'`：服务端音频 URL,RN 直接 HTTP 流式播放（推荐,首响低）
- `kind:'file'`：写共享目录,IPC 只传路径（零拷贝、可离线）
- `kind:'base64'`：兜底短音频（限长,避免大消息）

IPC 只传几十字节的路径/URL,序列化开销可忽略;音频数据走 HTTP/文件,不占 IPC 带宽。

## 分层

### RN 侧（只有原生能力 + UI + IPC）
```
src/core/voice/adapters/   KWS/VAD/ASR(本地) + GatewayTts(远程TTS桥接，URI回播放)
src/core/session/          VoiceSession 状态机（音频编排 + IPC 收发）
src/core/nodejs/           IPC runtime + NodeJsAiHandler（文本↔网关桥接，唯一通信桥）
src/ui/                    VoiceOrb / ChatCards / SettingsSheet / 主题
```
> RN 侧不再有 ai/ skills/ tools/ mcp/ 业务目录，也没有 llmAdapters / ApiTts / ApiAsr —— 这些逻辑全在网关。

### 网关侧
```
nodejs-assets/nodejs-project/
  index.js       入口组装
  controller/    IPC 协议/路由/错误封装
  service/       aiService(AgentScope) / apiService(远程API) / mcpService / tools / skills / dbService / dbAdapter
  orm/           Drizzle ORM：client / schema / mapper / drizzle 迁移
```

## 为什么 MCP 用 AgentScope

`HTTPMCPClient` 原生支持 `sse` / `streamable-http` 双协议,session 由 SDK 管理。网关 `mcpService` 额外做定时探活（`listTools`）+ 失效重连（close+connect），应对服务端重启导致 session 丢失。工具通过 `Toolkit.registerMCPClient` 注册,供 Agent function calling 使用。
