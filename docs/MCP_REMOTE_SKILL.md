# Skill 与工具

## AI 引擎

AI 编排使用 **AgentScope TS**（`@agentscope-ai/agentscope`），全部运行在 RN 侧：

```
Agent = sysPrompt（含远程 Skill 指引）+ RnChatModel + Toolkit（本地工具 + MCP 工具）
replyStream → TEXT_BLOCK_DELTA（正文→TTS）/ THINKING_BLOCK_DELTA（思考→仅展示）
```

- `src/core/ai/RnAiHandler.ts`：每轮对话 `createLocalToolkit()` → `initRemoteMcp(toolkit, cfg)`，把本地工具和远程 MCP 工具注册进同一个 Toolkit，交给 Agent 做 function calling。
- `src/core/ai/RnChatModel.ts`：继承 AgentScope `ChatModelBase`，用 XHR 直连 LLM API，绕开 SDK 自带的 openai / ReadableStream 依赖（RN Hermes 不支持）。

没有嵌入式 Node.js 网关，也没有 `agentScopeHandler.ts` / `ToolRegistry` 这类旧抽象——早期网关方案已移除。

## 工具来源

| 来源 | 注册位置 | 执行位置 |
| --- | --- | --- |
| 本地工具 | `src/core/tools/index.ts#createLocalToolkit` | 设备 |
| 系统工具 | 同上 | 设备；结果 emit 给 App 渲染 UI |
| 远程 MCP 工具 | `initRemoteMcp` 从 `tools/list` 拉取 | MCP 网关 / 上游，前缀 `mcp__` |
| 远程 Skill | `skill://` MCP resources（REST 回退） | 正文注入 systemPrompt，由 LLM 决定调用 |

本地工具：`get_current_location`、`reverse_geocode`、`get_current_time`（`locationTool.ts` / `timeTool.ts`），可由 `config.builtins` 分别关闭。

系统工具始终注册，不受 builtins 开关控制：

| 工具 | 作用 |
| --- | --- |
| `show_data_report` | 问数报表：LLM 传 columns/rows/chartType，客户端在光球下方渲染自绘图表/明细表 |
| `show_data_list` | 侧边列表（好价等）：条目可打开/复制链接，title 由 skill 动态传入 |
| `open_link` | 通用打开链接：LLM 反问确认、用户同意后才 App 内 WebView 打开 |
| `read_skill` | 本地意图匹配未命中时，让 LLM 自行读取远程 skill 正文 |
| OAuth 登录工具 | 问数等场景需要授权时调用，弹确认框、授权成功自动续问 |

## 远程 Skill：渐进披露

```
MCP resources/list  → skill://<name>（清单：名称 + 描述，REST GET /skills 回退）
MCP resources/read  → skill://<name>（正文 markdown，REST GET /skills/{name} 回退）
```

- 规则**不在 App 硬编码**：Skill 正文由服务端维护，拉取后经 `skillsToPromptAddon()` 注入 systemPrompt，让 LLM 知道「遇到统计/报表等场景要调工具」。
- 清单启动时由 `App.tsx` 调 `warmSkillCache()` 后台预热（fire-and-forget，不阻塞启动）；正文按用户问题匹配后才拉，最多等 2s。
- 服务端推 `notifications/resources/list_changed` 时清缓存，下次对话重新拉清单。
- 失败降级：任一环节失败只记日志、返回空列表，绝不影响助手其余能力；`retryCount` 次重试 + 指数退避。
- 单条详情失败不影响其它 Skill。

配置：

```ts
{
  remoteSkills: {
    baseUrl: 'http://10.0.2.2:19529',   // 服务根地址
    apiKey: '<from-secure-storage>',
    retryCount: 2,
    refreshMs: 60000,                    // 0 = 只拉一次
  },
}
```

## MCP 两种传输协议

`src/core/tools/mcpTool.ts` + `mcpTransport.ts`（`RnMcpTransport` 用 fetch + 文本解析 SSE，绕开 RN Hermes 不支持的 ReadableStream）：

| 协议 | 配置 | 流程 |
| --- | --- | --- |
| SSE | `transport: 'sse'` | `GET /mcp/sse` → `endpoint` 事件 → POST JSON-RPC |
| Streamable HTTP | `transport: 'streamable-http'` | `POST initialize` 取 `mcp-session-id` → 带该头 POST `tools/list` / `tools/call` |

Streamable HTTP 走单端点 `/mcp/`，响应可能是 `text/event-stream`（从 `data:` 解析 JSON-RPC），握手必须从响应头拿 `mcp-session-id`，后续请求都带该头。

配置：

```ts
{
  mcp: {
    enabled: true,
    transport: 'streamable-http',          // 或 'sse'
    url: 'http://10.0.2.2:19529/mcp/',     // 真机用局域网 IP
    apiKey: '<from-secure-storage>',
    only: ['周边查询', '天气'],             // 可选：只注册指定工具
  },
}
```

## 调用链

```
用户输入 → RnAiHandler.replyStream()
  ├─ 按问题匹配 skill 正文 → 注入 sysPrompt（渐进披露）
  ├─ createLocalToolkit() → 本地/系统工具进 Toolkit
  ├─ initRemoteMcp(toolkit) → MCP 工具进 Toolkit
  └─ Agent.function calling → 工具执行 → 结果回填对话
       ├─ show_data_report → App emit dataReport → 光球下方报表
       ├─ show_data_list   → App emit dataList   → 侧边列表
       └─ open_link        → 弹确认框 → WebView
```

## 失败降级

- MCP 连接 / 发现失败 → 仅本地工具可用；
- 远程 Skill 拉取失败 → sysPrompt 无指引段，但助手其余能力正常；
- OAuth 未授权 → 工具秒回确认框，点授权后台执行、成功后自动续问；
- 任一失败都不阻塞本地语音闭环。

调试面板（debug 模式）显示 `MCP:<cfg>/<phase> toolsN resN cliN sid:... err:...`，分别对应配置、阶段、工具数、资源数、客户端数、会话 id、最近错误。
