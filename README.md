# xiaoxiong-app

基于 React Native 的移动端语音助手项目，实现完整闭环：

```
本地 KWS 唤醒 → VAD 切段 → ASR 识别 → LLM 生成 → TTS 播报 → 打断重听
```

设计约束（来自方案）：

- **KWS 必须完全本地、免费**：sherpa-onnx KWS，离线、无 API Key、无按次费用
- **只接受 ASR / LLM / TTS 三项付费**：其余环节（唤醒、VAD、音频采集/重采样、原生桥接、模型分发、流水线编排）全部由 MIT / Apache-2.0 开源组件承担
- **iOS / Android 双端**：React Native + 原生推理模块
- **AI 逻辑可自定义**：Skill 路由 + function/tool calling + 可替换 AI Handler
- **嵌入式 Node.js 编排**：`nodejs-mobile-react-native` 把 AI 逻辑/工具/Skill 放进设备内 Node.js 运行时（失败自动回退端侧）
- **MCP + 远程 Skill**：支持 MCP 的 SSE / Streamable HTTP 两种协议，自动发现工具；Skill 从远程清单加载
- **AI 引擎**：AgentScope TS（`@agentscope-ai/agentscope@^0.0.15`，当前最新稳定版），流式分离正文/思考，原生 function calling
- **国际化 + 主题设置**：中文 / English、深色 / 浅色，偏好本地持久化

## 技术选型

| 模块 | 选型 | 许可证 | 说明 |
| --- | --- | --- | --- |
| KWS | `@siteed/sherpa-onnx.rn` / `react-native-voice-activator` | Apache-2.0 / MIT | 完全本地，模型约 3.3MB |
| VAD | Silero VAD（sherpa-onnx 内置） | MIT | 无遥测、无 Key、无注册 |
| ASR | sherpa-onnx（Whisper/SenseVoice/Zipformer）或 API | Apache-2.0 | 流式/离线可选 |
| LLM | `llama.rn`（GGUF）或 API | MIT | iOS Metal / Android CPU+OpenCL |
| TTS | sherpa-onnx（VITS/Kokoro/Matcha）或 API | Apache-2.0 | 支持流式 PCM 播放，按句播报 |

明确排除 `RunAnywhere`：其自定义许可证有融资/年收入阈值，生产模式需 API Key 与用量计费，与“其他不想花钱”冲突。

## 目录结构

```
src/
├── config/                  # 配置（密钥从外部注入，禁止硬编码）
├── core/
│   ├── ai/                  # AI Handler、ToolRegistry、SkillRouter
│   ├── session/VoiceSession.ts  # 会话状态机 + 打断
│   ├── voice/
│   │   ├── adapters/        # 原生/API 适配层（唯一需要随包版本调整的地方）
│   │   ├── types.ts         # 统一接口
│   │   ├── modelPaths.ts    # 平台模型路径 + 按句切分
│   └── factory.ts           # 按配置组装组件
├── i18n/                    # 国际化（zh-CN / en-US）
├── nodejs/                  # 嵌入式 Node.js 运行时桥接 + AiHandler
├── mcp/                     # MCP 客户端（SSE / Streamable HTTP）+ 工具桥接
├── skills/remote.ts         # 远程 Skill 清单加载
└── ui/                      # VoiceOrb、ChatCards、SettingsSheet、主题
nodejs-assets/nodejs-project/# Node.js 侧入口（AI 逻辑/工具/Skill）
gateway/                     # 嵌入式 Node.js 网关（AgentScope + 工具 + Skill + SQLite）
docs/
├── ARCHITECTURE.md          # 架构与闭环时序
├── MODEL_SETUP.md           # 模型下载与路径配置
├── API_SETUP.md             # ASR/LLM/TTS 走 API 的配置
├── I18N_THEME.md            # 国际化与主题设置
├── NODEJS_MOBILE.md         # 嵌入式网关
├── MCP_REMOTE_SKILL.md      # MCP/远程 Skill 与工具
├── AUDIO_SESSION.md         # 音频会话（可选增强）
└── SQLITE_PERSISTENCE.md    # SQLite（Drizzle ORM）持久化
```

## 快速开始

```bash
npm install
# Android
npx react-native run-android
# iOS（先装 CocoaPods）
cd ios && bundle install && bundle exec pod install && cd ..
npx react-native run-ios
```

> 原生模块版本：`package.json` 中三个语音包使用 `latest`。由于这些包 API 演进较快，若与 `src/core/voice/adapters/` 中的示例注释不一致，**只改 adapters 层**，业务代码无需变动。

## 配置 API 模式

通过构建时注入 `__APP_CONFIG__`（或后续接入原生配置桥接）即可让 ASR/LLM/TTS 走 API：

```ts
{
  asr: { backend: 'api', api: { baseUrl, apiKey, model } },
  llm: { backend: 'api', api: { baseUrl, apiKey, model } },
  tts: { backend: 'api', api: { baseUrl, apiKey, model } },
}
```

KWS 始终本地，不受此配置影响。详见 `docs/API_SETUP.md`。

## 自定义 AI 逻辑 / 工具 / Skill

```ts
const { tools, skills } = buildVoiceSession();

skills.register({
  name: 'weather',
  description: '查天气',
  match: t => t.includes('天气'),
  run: async (t, { callTool }) => callTool('get_weather', { city: '北京' }),
});

tools.register({
  name: 'get_weather',
  description: '获取城市天气',
  parameters: { type: 'object', properties: { city: { type: 'string' } } },
  execute: async ({ city }) => `${city}：晴，25℃`,
});
```

或直接替换 `components.aiHandler` 为任意 `AiHandler` / `AsyncGenerator`。

## 关键工程注意点

1. **模型体积**：App 只内置 KWS 模型；ASR/TTS/LLM 首次使用时按需下载到本地目录，用绝对路径加载。
2. **首响延迟**：整条串行链路可能达秒级；用流式 ASR + LLM 流式输出 + 按句 TTS 压缩首响。
3. **回声/自唤醒**：TTS 播放期间暂停 KWS/ASR 音频馈入（`pauseMicWhileSpeaking`），播放结束后恢复。
4. **低端 Android**：RAM ≤ 4GB 时 `n_gpu_layers` 必须为 0，否则 Metal/OpenCL 缓冲区分配会崩溃。
5. **Expo**：原生模块不支持 Expo Go，如需 Expo 必须先 `expo prebuild` 进入 bare workflow。
