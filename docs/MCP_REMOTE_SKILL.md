# Skill 与工具（参照现有 gateway 设计）

## AI 引擎：AgentScope TS 优先

与现有 `xiaoxiong-app/gateway` 一致，AI 编排使用 **AgentScope TS**：

```
Agent = sysPrompt（含远程 Skill 指引）+ OpenAIChatModel + Toolkit（本地工具 + MCP 工具）
replyStream → TEXT_BLOCK_DELTA（正文→TTS）/ THINKING_BLOCK_DELTA（思考→仅展示）
```

Handler 优先级（`src/core/factory.ts`）：

1. **AgentScope TS** —— 配了 LLM API 时优先，能力最完整（原生 function calling、多轮、工具自动执行）
2. **嵌入式 Node.js** —— 设备内 Node.js 编排（nodejs-mobile）
3. **简单 Handler** —— 端侧/API LLM + JS 侧 Skill 路由

`src/core/ai/agentScopeHandler.ts` 动态加载 AgentScope，未安装时自动降级，不阻塞 App 启动。

## 四种组合

| 组合 | 定义位置 | 执行位置 | 前缀 |
| --- | --- | --- | --- |
| 本地 Skill | App 代码（`skills.register`） | 设备 | 无 |
| 远程 Skill | 服务端 19529 `GET /skills` + `/skills/{name}` | 正文注入 sysPrompt | — |
| 本地工具 | App 代码（`tools.register`）→ Toolkit | 设备 | 无 |
| 远程 MCP 工具 | MCP 网关 `tools/list` → Toolkit | model-proxy / 上游 | `mcp__` |

统一入口：`ToolRegistry.callTool(name, args)`。AgentScope 的 Toolkit、嵌入式 Node.js、简单 Handler 都走它。

## 远程 Skill：渐进披露（与现有 gateway 一致）

```
GET /skills              → { skills: [{ name, description }] }（仅启用项，摘要）
GET /skills/{name}       → { name, description, content(markdown) }
```

- 规则**不在 App/网关硬编码**：Skill 正文由服务端维护，拉取后经 `skillsToPromptAddon()` 注入 systemPrompt，让 LLM 知道「遇到统计/报表等场景要调工具」。
- 失败降级：任一环节失败只记日志、返回空列表，绝不影响助手其余能力；`retryCount` 次重试 + 指数退避（500ms×2^n，上限 5s）。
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

`src/core/mcp/client.ts` 统一支持：

| 协议 | 配置 | 流程 |
| --- | --- | --- |
| SSE | `transport: 'sse'` | `GET /mcp/sse` → `endpoint` 事件 → POST JSON-RPC |
| Streamable HTTP | `transport: 'streamable-http'` | `POST initialize` 取 `mcp-session-id` → 带该头 POST `tools/list` / `tools/call` |

与现有 gateway 的 `mcpToolCatalog.ts` 一致：Streamable HTTP 走单端点 `/mcp/`，响应可能是 `text/event-stream`（从 `data:` 解析 JSON-RPC），握手必须从响应头拿 `mcp-session-id`，后续请求都带该头。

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

## 内置本地工具与 Skill（默认开启）

| 能力 | 工具名 | Skill 命中词 | 实现 |
| --- | --- | --- | --- |
| 定位 | `get_current_location` | 我在哪 / 附近 / 位置 / where / nearby | `src/core/tools/builtinTools.ts` |
| 时间 | `get_current_time` | 几点 / 今天几号 / 星期几 / what time | `src/core/tools/builtinTools.ts` |

- 工具在 `buildVoiceSession()` 时由 `registerBuiltinTools()` 注册到 `ToolRegistry`，AgentScope 的 Toolkit 自动获得 function calling 能力。
- Skill 由 `registerBuiltinSkills()` 注册，关键词命中后**不经过 LLM**，直接 `callTool` 返回结果。
- 定位需 App 注入 `locationProvider`（读最近上报位置）或 `requestLocation`（请求一次定位并等待）；未授权返回友好提示，不报错。
- 配置 `builtins: { location: false, time: false }` 可关闭（默认都开）。

## 四种能力注册示例

```ts
const { tools, skills } = buildVoiceSession();

// 本地工具
tools.register({
  name: 'get_time', description: '当前时间', parameters: {},
  execute: () => new Date().toISOString(),
});

// 本地 Skill（关键词命中，直接执行）
skills.register({
  name: 'time', description: '问时间',
  match: t => t.includes('几点') || t.includes('时间'),
  run: async (_t, { callTool }) => `现在是 ${await callTool('get_time', {})}`,
});

// 远程 MCP 工具 + 远程 Skill：initRemoteCapabilities 自动拉取并注册
await initRemoteCapabilities(tools, skills);
```

## 失败降级

`initRemoteCapabilities()` 在 App 启动时异步调用：
- MCP 连接/发现失败 → 仅本地工具可用；
- 远程 Skill 拉取失败 → sysPrompt 无指引段，但助手其余能力正常；
- 任一失败都不阻塞本地语音闭环。

`tools.list()` / `skills.list()` 按 `source` 区分本地 / 远程能力，便于调试与管理页。
