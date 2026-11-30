# audio-tool（安抚提示音生成工具）

开发时工具：把固定安抚话术合成为 MP3，打包进 App 后离线可播，**不依赖网络/TTS 引擎**。运行时 App 不依赖本目录。

## 生成方式

文案 → MP3 走 model-proxy 的 OpenAI 兼容 TTS 接口 `POST /voice/v1/audio/speech`（与现有 xiaoxiong-app 的 audio-tool 一致），不再用 `say` 硬编码。

| 项 | 值 |
| --- | --- |
| 核心脚本 | `generate-cues.sh` |
| 配置 | `.env`（从 `.env.example` 复制，已 gitignore） |
| 接口 | `POST {VOICE_BASE_URL}/v1/audio/speech` |
| 输出 | `../assets/sounds/`（App 打包资源） |

## 用法

```bash
audio-tool/generate-cues.sh                 # 生成全部 12 个（中英各 6）
audio-tool/generate-cues.sh soothe_asr_failed  # 只生成指定
```

前提：model-proxy 语音服务已启动（19529），`.env` 从模板复制并按环境修改。

## 提示音清单（与 `src/core/i18n` 的 `soothe.*` 对应）

| 文件 | 用途 |
| --- | --- |
| `soothe_asr_failed_{zh,en}.mp3` | ASR 失败："没听清，请再说一遍" |
| `soothe_llm_failed_{zh,en}.mp3` | LLM 失败："暂时想不出来" |
| `soothe_tts_failed_{zh,en}.mp3` | TTS 失败兜底 |
| `soothe_slow_llm_{zh,en}.mp3` | LLM 慢："让我想想" |
| `soothe_slow_asr_{zh,en}.mp3` | ASR 慢："正在识别中" |
| `soothe_slow_tts_{zh,en}.mp3` | TTS 慢："马上说给你听" |

`src/core/audio/sootheSounds.ts` 用静态 `require` 引用这些文件（Metro 要求字面量路径），按当前 locale 选择中/英资源。
