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

## 问数实现与命中排查

### 命中机制（为什么有时慢一轮）

`loadSkillAddon()`（`src/core/ai/RnAiHandler.ts`）每轮按用户问题匹配 skill：

- **命中**：把对应 skill 正文注入 systemPrompt → LLM 第 1 轮就调对问数工具（快）；
- **未命中**：只注入 skill 清单（manifest）+ `read_skill` 提示 → LLM 第 1 轮先调 `read_skill` 读正文，第 2 轮才调问数工具（多一轮往返，表现为「问数慢」）。

匹配函数 `matchSkillsByText()`（`src/core/tools/remoteSkill.ts`）：把问题与每个 skill 的 `name + description` 转成汉字 bigram（相邻两字），统计重合数，**只保留重合数最高的 skill**（并列保留）。name 参与匹配是为了捞回「问法里的词只在名字里出现」的漏命中；取最高是为了避免「用 askdata 查」这类宽泛问法同时命中多个 skill、把无关正文一起塞进 prompt。

### 服务端 description 关键词覆盖（关键）

命中率主要取决于服务端 `/skills` 返回的 description，App 侧改不了。关键词要**口语化、覆盖高频问法**，用 `/` 分隔。当前 `askdata-query` description（2026-12-10 补过）：

```
统计/报表/数量/成绩/多少/几个/班/单/卖了/销售额/订单/各年级等数据查询：调用 askdata MCP 工具查真实数据，结果由报表展示区渲染
```

- 冒号前是匹配关键词（缺「多少/班/单/订单」时，「各年级有多少班」「昨天卖了多少单」会漏命中）；
- 冒号后是操作指引（告诉 LLM 调哪个工具、结果怎么展示），**不要删**。

线上检查：`curl -sS https://25946kt718.goho.co/skills | python3 -m json.tool | grep -A2 askdata`

### 快速排查步骤

1. **确认 App 拉到最新清单**：debug 面板看 `SKILL:<数量>(<来源>) [names]`。清单有 5 分钟缓存（`refreshMs`），服务端改了 description 后需杀 App 重启或等缓存过期。
2. **看每轮命中**：debug 面板 `SKILL-match:<name>`（`remoteSkillDebug.lastMatch`）显示最近一次问题命中的 skill。实测「各年级有多少班」应为 `askdata-query`；若显示 `(无)` 或走了 `read_skill`，说明 description 关键词没覆盖该问法。
3. **确认 MCP 工具已发现**：`MCP:.../gotN toolsN`（N 应 > 0，当前线上 22 个）。工具数为 0 时问数必然失败。
4. **确认授权**：问数需 OAuth token，`OAUTH-state` 显示 token 状态；未授权会弹确认框，授权后自动续问。

### 已做的提速（2026-12-10）

- `initRemoteMcp` 与 `loadSkillAddon` 改为 `Promise.all` 并行，省一次握手往返；
- skill 匹配纳入 name，并按重合度取最优，既捞回漏命中又消除多命中的无关正文注入。

### 提速评估结论（2026-12-10 实测）

**意图分类接口不接**（`POST /intent/v1/classify`）：

- 服务端有该接口（正则 + 向量混合，默认不调 LLM），但实测正则命中稳定 ~220ms、冷启动 2.5~9.5s；本地 bigram 匹配 0ms。
- 每轮都调：花 0.22s × 100%，只省 0.95s × 20%（未命中率）≈ 0.19s → 净亏。
- 仅未命中时调：理论省 ~0.15s/问数，但实测分类在刁钻问法上判错率高（「上个月经营情况怎么样」→ chitchat、「卖得最好的是什么」→ shopping），救不回本地漏网 → 实际收益≈0。
- 结论：补服务端 description 关键词更划算（零请求、零延迟，高频命中率已 100%）。

**网络侧（iOS + 公网，已到物理下限）**：

- `API_BASE` 是公网穿透域名 `https://25946kt718.goho.co`，iOS 访问不了内网 IP，P0「改内网 IP」不适用。
- 耗时分解：冷 DNS 解析 ~5.4s（一次性，App 启动时 `warmSkillCache()` 已提前触发预解析）；热态请求 ~220ms（DNS+TLS），Keep-Alive 第二请求 connect=0、总耗时 ~100ms，原生网络层已复用连接。
- 服务端已优化：缓存/预热生效，实测 `/mcp/instances` 首次 5.2s → 热态 ~0.25s；`/skills`、`/llm/v1/models` 稳定 ~0.23s。
- 结论：网络与服务端侧可优化的都已做，剩余冷 DNS 是穿透域名固有延迟且只在冷启动发生，用户问数时已缓存。

**问数耗时的大头**：2 次 LLM 请求（各 ~0.95s）+ 1 次服务端查数（秒级）+ TTS 合成；客户端匹配/网络优化能动的不到 10%。要再提速需优化服务端 askdata 查数逻辑（SQL/报表缓存），本仓库看不到其实现。
