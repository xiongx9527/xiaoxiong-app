# 侧边数据列表（skill 驱动的系统工具）设计

## 意图

让 skill 工具调用产生的数据（当前是好价推荐 `smzdm_feed`）在屏幕侧边以列表形式展示，用户能直接看到条目、点开链接。由 **skill 驱动**：skill 正文指引 LLM 把工具结果传给一个本地系统工具 `show_data_list`，后者触发 UI 展示。问数（askdata）不在本次范围。

## 目标 / 非目标

- 目标：skill 拿到列表数据 → LLM 调 `show_data_list` → 侧边出现列表；条目显示图标（有则显示）+ 标题；有链接时显示「打开/复制/分享」按钮（先只实现打开，其余占位）；点 × 手动关闭，不随轮次自动消失
- 非目标：问数报表、通用工具列表、持久化回看、分享的实际功能（分享按钮占位）
- 打开链接：参照 app-product 独立 webview 页，用 App 内 WebView 模态 + 返回按钮（可返回列表），不跳外部浏览器
- 复制链接：已实现（expo-clipboard，点击后短暂显示「已复制」）

## 约束

- 服务端 `smzdm_feed` 返回 `content[0].text` 是 JSON 字符串：`{"keyword","match","items":[{"title","link"}]}`——无 icon/description 字段
- 组件支持 icon 字段（有则显示），当前数据不返回，暂不显示
- 音量红线：不碰音频会话/采集
- 侧边浮层不能遮挡中央光球与底部文字的主交互

## 方案（Approaches）

- **A. 新增系统工具 show_data_list（选中）**：注册本地工具，服务端 skill 正文写指引让 LLM 把 `smzdm_feed` 结果原样传入；工具执行时 emit `dataList` 事件给 App。真正 skill 驱动、扩展性好——新 skill 只需在服务端正文写一句指引，客户端不用改。
- B. 被动捕获 MCP 结果：`tools/call` 里检测 `smzdm_feed` 解析 emit；简单但写死工具名，新 skill 要改客户端代码。放弃。
- C. 服务端事件：改服务端下发；本次不做。

## 设计

1. **本地工具**（`src/core/tools/dataListTool.ts`）：`show_data_list`，参数 `payload`（smzdm_feed 结果的 JSON 字符串或对象，可含 `style` 字段）。执行时提取 items + style，emit `dataList` 事件。返回简短确认文本给 LLM（不干扰回答）。

**动态样式（客户端提供基础场景样式）**：
- 客户端内置**场景样式表**：`scene → 预设样式`（accent 色 / icon / compact）。如 `deals`（好价）用暖橙、`data`（问数）用蓝色，后续新场景在客户端加一条即可。
- 工具参数带 `scene` 名（服务端 skill 正文声明），客户端查表得基础样式——服务端不传颜色/图标，避免把 UI 搞乱。
- **默认样式**：客户端提供一套默认样式；scene 缺失或样式表查不到时回退到默认，保证任何列表都能正常显示、不出现裸列表。
- 可选 `style` 覆盖字段（白名单：`accent` hex、`icon` http/https、`compact` bool），格式校验非法值忽略。服务端需要微调时可用，但默认走客户端基础样式。
- 这样"不同场景样式不一样"由客户端统一把控，服务端 skill 只声明 scene；两边职责清晰，服务端随时可改 skill 正文不影响 UI 稳定。
2. **工具注册**（`createLocalToolkit`）：把 `show_data_list` 加入本地工具箱（与定位/时间并列）。
3. **skill 正文（服务端维护）**：「拿到列表后调用 show_data_list 展示」这句指引写在服务端 skill 正文里（服务端随时可改），客户端不追加、不硬编码。客户端只负责提供 `show_data_list` 工具和 UI。
4. **事件**（`voice/types.ts` + `factory.ts`）：新增 `dataList` 事件，`metadata.items` 携带数组。
5. **UI（通用壳 + 内容）**：
   - `src/ui/SidePanel.tsx`：通用侧边容器壳——场景样式表 + 收缩/展开（点标题栏切换 ▴/▾）+ × 关闭，收起时只留标题栏；`children: ReactNode` 可放任意内容（dataList、任务子组件等）。
   - `src/ui/DataListPanel.tsx`：塞进 SidePanel 的一种内容——条目 = 图标（可选）+ 标题；有 link 时「打开/复制/分享」按钮：打开用 App 内 WebView 模态（顶部返回按钮可返回，参照 app-product 独立 webview 页），复制用 expo-clipboard（短暂「已复制」），分享占位。
6. **生命周期**：出现后常驻直到 × 关闭；新数据替换内容。

## 我的调用（待实现者确认）

- 列表宽度：屏宽 ~38%，右侧距边 12，顶部在状态栏下方
- 样式复用 `theme.ts` tokens，跟随主题
- 事件 payload 用 `metadata: { items }`，不改 `VoiceEvent` 结构（只加 type 字面量）
