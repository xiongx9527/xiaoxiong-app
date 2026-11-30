# 嵌入式 Node.js（nodejs-mobile-react-native）

## 定位

对应 DeepSeek 方案中的「Node.js 编排」路线，但把 Node.js 运行时嵌入设备：

```
React Native (UI + 音频采集/播放)
   │  channel 消息
   ▼
嵌入式 Node.js (nodejs-assets/nodejs-project/main.js)
   │  AI 逻辑 / 工具调用 / Skill 路由
   ├── 云端 LLM API
   ├── 本地 GGUF（@ameva/runtime / zedoth）
   └── 自定义工具
```

这样满足了「支持 Node.js」的诉求，同时 KWS 仍完全本地、ASR/LLM/TTS 可走 API。

## 目录

- `src/core/nodejs/runtime.ts` — 启动运行时、消息通道封装；动态 `require`，未安装原生模块时不影响启动
- `src/core/nodejs/NodeJsAiHandler.ts` — 把 AiHandler 接口桥接到 Node.js（流式 token / 工具调用 / 中断）
- `nodejs-assets/nodejs-project/main.js` — Node.js 侧入口，内置 Skill 示例与工具调用示例

## 接入流程

`src/core/factory.ts#buildVoiceSession()`：
1. `startNodeRuntime()` 启动嵌入式 Node.js；
2. 成功 → `createNodeJsAiHandler()` 作为会话的 AI Handler；
3. 失败 → 回退到 `createAiHandler({ llm, tools, skills })`（端侧/API LLM + JS 侧路由）。

业务层无感知，VoiceSession 仍只依赖 `AiHandler` 接口。

## 消息协议

| 方向 | type | 说明 |
| --- | --- | --- |
| RN → Node | `ai.request` | 文本 + 历史 + 工具清单 |
| Node → RN | `ai.token` | 流式增量 |
| Node → RN | `ai.done` / `ai.error` | 结束/错误 |
| Node → RN | `tool.call` | 请求执行 RN 侧注册的工具 |
| RN → Node | `tool.result` | 工具执行结果 |

## 注意事项

- `nodejs-mobile-react-native` 原生集成较重（iOS/Android 需额外配置），且与 RN 新版本的兼容性需在实机验证；本骨架通过动态加载 + 回退保证「没装也能跑」。
- Node.js 侧脚本放在 `nodejs-assets/nodejs-project/`，由原生构建打包进 App。
- 密钥不要写进 Node.js 脚本，应从 RN 侧通过消息注入或安全存储读取。
