# ASR / LLM / TTS 走 API

KWS 始终本地；只有 ASR / LLM / TTS 可配置为 API（这是唯一允许付费的三项）。

## 配置注入

`src/config/index.ts` 从构建时全局 `__APP_CONFIG__` 读取配置。示例（Babel 插件 / 原生桥接注入，禁止把密钥写进源码）：

```ts
window.__APP_CONFIG__ = {
  asr: {
    backend: 'api',
    api: {
      baseUrl: 'https://your-asr.example.com/v1',
      apiKey: '<from-secure-storage>',
      model: 'whisper-large-v3',
    },
  },
  llm: {
    backend: 'api',
    api: {
      baseUrl: 'https://your-llm.example.com/v1',
      apiKey: '<from-secure-storage>',
      model: 'qwen-plus',
    },
  },
  tts: {
    backend: 'api',
    api: {
      baseUrl: 'https://your-tts.example.com/v1',
      apiKey: '<from-secure-storage>',
      model: 'tts-1',
    },
  },
};
```

## 接口约定

| 能力 | 端点 | 请求 | 响应 |
| --- | --- | --- | --- |
| ASR | `POST /audio/transcriptions` | multipart: `file` (WAV 16k), `model` | `{ text }` |
| LLM | `POST /chat/completions` | `{ model, stream: true, messages }` | SSE `data: {...delta.content}` |
| TTS | `POST /audio/speech` | `{ model, input, voice }` | 音频二进制 |

三者都兼容 OpenAI 风格，便于替换供应商。

## 注意事项

- 密钥不要进代码仓库；用安全存储（Keychain / Keystore）在运行时注入。
- ASR 适配器 `ApiAsr` 把 Int16 PCM 封装成 WAV（16kHz 单声道）后上传；生产环境建议写临时文件而非 data URI，避免大内存占用。
- LLM 适配器 `ApiLlm` 解析 SSE 增量，遇到 `[DONE]` 或流结束即停止；用 `AbortController` 支持打断。
- TTS API 返回整段音频，无法按句流式播放；若需要更低首响，优先用端侧 sherpa-onnx 流式 TTS。
- `config.tts.backend = 'system'` 可用系统 TTS 零成本验证闭环（无音色控制）。
