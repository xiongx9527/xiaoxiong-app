# 嵌入式 Node.js（nodejs-mobile-react-native）

## 定位

对应 DeepSeek 方案中的「Node.js 编排」路线，但把 Node.js 运行时嵌入设备：

```
React Native (UI + 音频采集/播放，主线程 JS 上下文)
   │  IPC（nodejs-mobile channel，跨线程异步消息，非共享内存）
   ▼
嵌入式 Node.js (nodejs-assets/nodejs-project/index.js，独立 JS 线程/isolate)
   │  AI 逻辑 / 工具调用 / Skill 路由
   ├── 云端 LLM API
   ├── 本地 GGUF（@ameva/runtime / zedoth）
   └── 自定义工具
```

这样满足了「支持 Node.js」的诉求，同时 KWS 仍完全本地、ASR/LLM/TTS 可走 API。

## 目录

- `src/core/nodejs/runtime.ts` — 启动运行时、消息通道封装；动态 `require`，未安装原生模块时不影响启动
- `src/core/nodejs/NodeJsAiHandler.ts` — 把 AiHandler 接口桥接到 Node.js（流式 token / 工具调用 / 中断）
- `nodejs-assets/nodejs-project/index.js` — Node.js 网关入口（只做组装与启动）
- `nodejs-assets/nodejs-project/controller/` — 通信层：协议解析、消息路由、错误封装
- `nodejs-assets/nodejs-project/service/` — AI 编排、持久化 adapter、本地 tools/skills
- `nodejs-assets/nodejs-project/orm/` — ORM/Mapper（Drizzle）+ drizzle 迁移

## 接入流程

`src/core/factory.ts#buildVoiceSession()`：
1. `startNodeRuntime()` 启动嵌入式 Node.js；
2. 成功 → `createNodeJsAiHandler()` 作为会话的 AI Handler；
3. 失败 → 回退到 `createAiHandler({ llm, tools, skills })`（端侧/API LLM + JS 侧路由）。

业务层无感知，VoiceSession 仍只依赖 `AiHandler` 接口。

## 通信机制：IPC（进程/线程间消息）

RN 主线程与嵌入式 Node.js 是**两个独立 JS 上下文**，不走共享内存，而是通过 `nodejs-mobile` 的 `channel` 做异步消息传递：
- 发送端 `channel.send(msg)` → 序列化 → 跨线程队列 → 接收端 `message` 事件；
- 因此所有消息必须是**可序列化数据**（字符串/数字/对象/数组），**不能传函数、类实例、Promise**；
- 请求/响应用 `id` 配对（如 `ai.request` → `ai.token`/`ai.done`，`tool.call` → `tool.result`，`db.*` → `db.result`）；
- 不是 HTTP / WebSocket，也不是直接函数调用。

## 消息协议

| 方向 | type | 说明 |
| --- | --- | --- |
| RN → Node | `ai.request` | 文本 + 历史 + 工具清单 |
| Node → RN | `ai.token` | 流式增量 |
| Node → RN | `ai.done` / `ai.error` | 结束/错误 |
| Node → RN | `tool.call` | 请求执行 RN 侧注册的工具 |
| RN → Node | `tool.result` | 工具执行结果 |

## 为什么用 IPC（channel）而不是 HTTP

| 维度 | IPC（nodejs-mobile channel） | 本地 HTTP（如 localhost 起服务） |
| --- | --- | --- |
| 延迟 | 低（进程内队列，无网络栈/握手） | 较高（TCP + HTTP 解析） |
| 依赖 | 随 nodejs-mobile 原生模块自带 | 需额外起 HTTP server、端口管理 |
| 平台限制 | iOS/Android 由 nodejs-mobile 统一支持 | iOS 后台/沙箱端口访问更受限 |
| 流式 | 逐条消息推送，天然支持 `ai.token` | 需 SSE / chunked，实现复杂 |
| 调试 | 数据不可直接 curl，需打日志 | 可直接 curl / 抓包，调试直观 |
| 跨进程 | 仅限本 App 内 RN ↔ Node | 可被同机其它进程访问（也是风险） |
| 序列化 | 消息必须可序列化 | JSON over HTTP，同样受限 |

结论：本场景是**同一 App 内两个 JS 上下文**通信，IPC 更轻、延迟更低、流式更自然，且无端口/防火墙问题；HTTP 的优势（可 curl 调试、跨进程）在这里用不上。若未来要把网关独立成设备上的单独进程/服务，再改为 HTTP + SSE 更合适。

## 注意事项

- `nodejs-mobile-react-native` 原生集成较重（iOS/Android 需额外配置），且与 RN 新版本的兼容性需在实机验证；本骨架通过动态加载 + 回退保证「没装也能跑」。
- Node.js 侧脚本放在 `nodejs-assets/nodejs-project/`，由原生构建打包进 App。
- 密钥不要写进 Node.js 脚本，应从 RN 侧通过消息注入或安全存储读取。
