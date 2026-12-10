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
- **RN 侧直接编排**：AgentScope Agent 在 App 主线程运行，无嵌入式 Node.js 网关 / IPC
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
│   ├── ai/                  # RnAiHandler（AgentScope）、RnChatModel（XHR 直连 LLM）
│   ├── session/             # VoiceSession 状态机 + 打断 + 空闲退下
│   ├── tools/               # 本地工具 + MCP 客户端/传输 + 远程 Skill + OAuth
│   ├── voice/
│   │   ├── adapters/        # 原生/API 适配层（唯一需要随包版本调整的地方）
│   │   ├── types.ts         # 统一接口
│   │   └── modelPaths.ts    # 平台模型路径 + 按句切分
│   ├── audio/               # 麦克风、音频会话、播放器、提示音
│   ├── storage/             # sqliteBridge（expo-sqlite 历史持久化）
│   ├── auth/                # OAuth 授权与令牌
│   ├── report/              # 报表数据模型（纯函数）
│   └── factory.ts           # 按配置组装组件
├── i18n/                    # 国际化（zh-CN / en-US）
└── ui/                      # VoiceOrb、SettingsSheet、HistoryDrawer、DataReportPanel
docs/
├── ARCHITECTURE.md          # 架构与闭环时序
├── MODEL_SETUP.md           # 模型下载与路径配置
├── API_SETUP.md             # ASR/LLM/TTS 走 API 的配置
├── I18N_THEME.md            # 国际化与主题设置
├── MCP_REMOTE_SKILL.md      # MCP/远程 Skill 与工具
├── PLAYER_SETUP.md          # TTS 播放器与提示音
├── AUDIO_SESSION.md         # 音频会话（可选增强）
└── SQLITE_PERSISTENCE.md    # SQLite（expo-sqlite）持久化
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

> 原生模块版本：`package.json` 中 `@siteed/sherpa-onnx.rn` 使用 `latest`。由于这类包 API 演进较快，若与 `src/core/voice/adapters/` 中的示例注释不一致，**只改 adapters 层**，业务代码无需变动。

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

本地工具在 `src/core/tools/index.ts#createLocalToolkit` 注册进 AgentScope `Toolkit`：

```ts
import { Toolkit } from '@agentscope-ai/agentscope/tool';

const toolkit = new Toolkit({
  tools: [{
    name: 'get_weather',
    description: '获取城市天气',
    parameters: { type: 'object', properties: { city: { type: 'string' } } },
    execute: async ({ city }) => `${city}：晴，25℃`,
  }],
});
```

Skill 正文由服务端维护，通过 `skill://` MCP resources 暴露，客户端不硬编码规则（见 `docs/MCP_REMOTE_SKILL.md`）。AI Handler 可通过 `src/core/ai/RnAiHandler.ts` 的 `createRnAiHandler()` 替换。

## 关键工程注意点

1. **模型体积**：App 只内置 KWS 模型；ASR/TTS/LLM 首次使用时按需下载到本地目录，用绝对路径加载。
2. **首响延迟**：整条串行链路可能达秒级；用流式 ASR + LLM 流式输出 + 按句 TTS 压缩首响。
3. **回声/自唤醒**：TTS 播放期间暂停 KWS/ASR 音频馈入（`pauseMicWhileSpeaking`），播放结束后恢复。
4. **低端 Android**：RAM ≤ 4GB 时 `n_gpu_layers` 必须为 0，否则 Metal/OpenCL 缓冲区分配会崩溃。
5. **Expo**：原生模块不支持 Expo Go，如需 Expo 必须先 `expo prebuild` 进入 bare workflow。

## 支持平台与最低版本

- **iOS 最低 16.4**：硬约束来自 KWS 唤醒库 `@siteed/sherpa-onnx.rn`（podspec 声明 `ios: 16.4`，预编译静态库）。配置在 `ios/Podfile` 的 `platform :ios, '16.4'` 与 `ios/xiaoxiongApp.xcodeproj/project.pbxproj` 的 `IPHONEOS_DEPLOYMENT_TARGET`。低于 16.4 的设备（如 iOS 15.1 的 iPhone 8）无法安装；升级到 16.4+ 或降级唤醒库才可覆盖。
- **Android 最低 API 24（Android 7.0）**：`android/build.gradle` 的 `minSdkVersion = 24`（targetSdk 36 / compileSdk 37）。

## 历史对话与数据报表

- 首页右上角「+」菜单：⚙ 设置 / ☰ 历史对话；设置页「历史对话」分组也提供「所有会话 ›」入口（进去只显示所有会话）。
- 历史页两个 tab：「当前会话」（本轮 session）/「所有会话」（默认）。两者都支持**关键词搜索**；所有会话额外支持**时间筛选**（近 1/3/7 天、全部）与**向上滑加载更早**的分页，每次打开默认滚到最新。
- 问数报表由服务端 skill 驱动，数据到达后先露小圆球（90s 倒计时，点开才出详情页），详情页支持追问（带确认框）。历史里点「查看数据详情」回看报表，追问列表随 payload 一起落库，也能直接追问；历史详情页的图表与首页共用 `DataDetailView`（单 Modal，避免 iOS 两个 Modal 冲突崩溃）。
- 小圆球倒计时用绝对到期时间 + 数据引用版本：新数据（同类/异类）到达会覆盖旧数据并重新倒计时；归零只清当前这份，不与新数据竞态。
- debug 面板（设置 → 其他设置 → 调试模式）显示 `SKILL-match:<name>`（最近一次问题命中的 skill）、`SKILL:<数量>(来源)`、`MCP:...`、`OAUTH-state` 等，用于排查问数命中与授权。详见 `docs/MCP_REMOTE_SKILL.md`。
