# OAuth2 授权码 + PKCE 接入交接文档（2026-12-05）

> 目标：问数（askdata）等工具按用户权限调用——每个客户端用自己的账号登录，token 随 MCP 请求传给网关，网关透传上游。服务端全包 PKCE 与密钥，客户端零密钥、零配置。

## 架构总览

```
1. LLM 调工具 → 网关返回 401/auth_required（需要授权）
2. LLM 调 oauth_authorize_url() → 服务端生成完整授权 URL（含 codeChallenge/state），返回客户端
3. 客户端打开系统浏览器 → 用户登录授权
4. 浏览器回调 xiaoxiongapp://oauth/callback?code=xxx&state=xxx → App 接收
5. 客户端调 oauth_exchange_code(code, state) → 服务端用保存的 codeVerifier + clientSecret 换 token，返回
6. 客户端存 token（expo-secure-store）
7. 后续所有 MCP 请求带 X-User-Token: <token>
8. 网关读 X-User-Token → 注入上游 Authorization: Bearer <token> → 用户级权限生效
```

---

## 服务端要做的（另一个 agent）

### A. 新增 MCP 工具 `oauth_authorize_url`
- 入参：可选 `provider`（如 `askdata`，不传用默认）
- 返回：`{ authorizeUrl: string, state: string }`
- 行为：服务端生成 codeVerifier + codeChallenge（PKCE），按 provider 取配置的 authorizeUrl/clientId/redirectUri（服务端注册好），拼完整授权 URL；**保存 codeVerifier 与 state 的映射**（按 state 关联，用于换 token 时校验 + 取 codeVerifier）
- 服务端配置：authorizeUrl、tokenUrl、clientId、clientSecret、redirectUri（`xiaoxiongapp://oauth/callback`）、scope

### B. 新增 MCP 工具 `oauth_exchange_code`
- 入参：`code`（授权码）、`state`（防 CSRF，与 A 返回的 state 一致）
- 返回：`{ access_token: string, refresh_token?: string, expires_in?: number }`
- 行为：校验 state → 取对应 codeVerifier → 用 tokenUrl + clientId + clientSecret + code + codeVerifier 换 token → 返回

### C. （可选）新增 MCP 工具 `oauth_refresh_token`
- 入参：`refresh_token`
- 返回：新的 `{ access_token, refresh_token?, expires_in? }`

### D. 网关改造：`mcp_gateway.py` 透传客户端 token
- 在 `tools/call` 处理里读请求头 `X-User-Token`
- 若存在，注入上游 `Authorization: Bearer <token>`（覆盖 script 注入的固定账号）
- 若不存在，fallback 到现有 script 逻辑（不影响未授权用户/其他工具）
- 注意：该 header 只影响上游调用，不影响网关自身的 API-Key 鉴权

### E. 上游服务注册 redirectUri
- 在授权服务方注册 `xiaoxiongapp://oauth/callback`

---

## 客户端要做的（本 App）

### 1. 配置 URL scheme（必须，否则回调接不到）
- iOS `Info.plist` 加 `CFBundleURLTypes` → `xiaoxiongapp`
- Android `AndroidManifest.xml` MainActivity 加 intent-filter：
  ```xml
  <intent-filter>
    <action android:name="android.intent.action.VIEW"/>
    <category android:name="android.intent.category.DEFAULT"/>
    <category android:name="android.intent.category.BROWSABLE"/>
    <data android:scheme="xiaoxiongapp"/>
  </intent-filter>
  ```
- 注意：改了原生配置需完整构建（pod install + archive），不能 fast build

### 2. OAuth 工具注册
- 新增本地工具 `oauth_login`（或由 LLM 调服务端 `oauth_authorize_url` 工具触发）
- 流程：调 `oauth_authorize_url` 拿 URL → `expo-auth-session` 的 `openAuthSessionAsync(url, 'xiaoxiongapp://oauth/callback')` → 拿 code/state → 调 `oauth_exchange_code` → token 存 `expo-secure-store`

### 3. token 存储
- `expo-secure-store`（keychain/keystore），不写 AsyncStorage（安全）
- key 按 provider 区分（如 `oauth_token_askdata`）

### 4. MCP 请求注入 token
- `mcpTool.ts` 的 headers() 里加：从 secure-store 读取 token，若有则 `h['X-User-Token'] = token`
- 全局 API Key 的 Authorization 保留，两者并存

### 5. 授权失败处理
- 用户取消/授权失败 → 静默，工具调用返回"需要授权"提示，不崩溃
- token 过期（上游返回 401）→ 清本地 token，下次自动重新走授权流程

---

## 更新（2026-12-05 晚）：服务端已就绪，客户端已实现

- 服务端 `oauth_authorize_url` 已加 `tokenHeader` 字段（实测返回 `tokenHeader: "X-SQLBOT-TOKEN"`），客户端从工具返回读取、不写死
- 服务端网关已实现 header 透传（`_current_request_headers()` → `extra_upstream_headers(req)`），客户端请求头原样传上游
- **客户端已实现**：URL scheme（iOS/Android）、`oauth_login` 本地工具、MCP 工具拦截（调 `oauth_authorize_url` 时自动走完整授权流程）、exp-o-secure-store 存 token/header、MCP 请求自动注入 header
- 待验证：真机完整授权流程（浏览器登录→回调→换 token→问数按用户权限）

## 实测发现（2026-12-05，重要）

- 服务端 OAuth 工具**已就绪**：`default__askdata__oauth_authorize_url()` 返回完整授权 URL（含 clientId/redirectUri=xiaoxiongapp://oauth/callback/state/code_challenge S256）；`default__askdata__oauth_exchange_code(code, state)` 已注册。契约与本文档一致。
- skill 已增至 4 个：askdata-query / smzdm-shopping / weather-query / amap-search。
- **askdata-query skill 内容与服务端代码不一致**（服务端 agent 需知）：
  - skill 说"网关自动用账号本凭据换 token 并缓存"——实测 `askdata__workspace_list` 报"未按照指定前缀提交 token，prefix=Bearer"，说明 server 的 script 没配/没生效。
  - skill 说"网关会把客户端请求头 X-SQLBOT-TOKEN: Bearer <token> 原样透传给上游"——但 `mcp_gateway.py` 的 `_call_upstream(qualified_name, arguments)` **没有 request 参数**，代码层面根本没有 header 透传。实测带 `X-SQLBOT-TOKEN: Bearer xxx` 仍报同样错误。
- 结论：askdata 工具目前实际不可用。要按用户权限区分，必须实现"客户端 token 透传"（本文档 D 项）；账号本凭据 script 方案不满足"每客户端权限不同"。

## 待确认（不阻塞开工）

- provider 命名：统一用 `askdata` 还是别的？客户端按 provider 存 token
- 是否多个授权服务并存（未来其他工具也要 OAuth）？设计上按 provider 区分，已预留
- codeVerifier 服务端保存的时效性（state 有效期），建议 5 分钟

## 非目标

- 客户端不存 clientSecret、不碰 tokenUrl 细节（服务端全包）
- 本次不做无授权服务的工具的改动（现有工具照常）
