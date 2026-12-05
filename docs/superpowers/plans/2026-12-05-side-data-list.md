# 侧边数据列表 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** skill 驱动的系统工具 `show_data_list` 把列表数据在屏幕侧边展示，不同场景用客户端预设的不同样式。

**Architecture:** 客户端注册本地工具 `show_data_list`（AgentScope Toolkit）；服务端 skill 正文声明 scene 并指引 LLM 把工具结果原样传入；工具执行时解析 items + scene，emit `dataList` 事件；App 订阅事件渲染右侧浮层，样式按 scene 查客户端样式表（有默认回退）。

**Tech Stack:** React Native 0.88 / TypeScript / AgentScope Tool（zod schema）/ expo `Linking` / 项目现有 `theme.ts` tokens

**Spec:** `docs/superpowers/specs/2026-12-05-side-data-list-design.md`

## Global Constraints

- 音量红线：不碰音频会话/采集，不影响播报音量
- 样式白名单：只接受 `accent`（hex）、`icon`（http/https）、`compact`（bool），非法值忽略回退默认
- 客户端提供 scene 样式表 + 默认样式；scene 缺失/未登记时走默认
- 列表项点击：打开链接用 `Linking.openURL`；复制/分享按钮占位不响应
- 出现后常驻直到用户点 × 关闭；新数据替换内容
- i18n 文案走 `t()`；不硬编码中文显示文案

## Review Focus

- 工具结果 `payload` 为非法 JSON / 无 items 数组 → 工具不 emit、返回简短失败确认，不抛错卡住 LLM
- `scene` 为未知值 → 回退默认样式，不渲染裸列表
- `style.accent` 非 hex / `style.icon` 非 http(s) → 忽略该字段、其余字段照常
- 链接非法（非 http(s)）→ 按钮隐藏或点击静默失败，不崩溃
- 列表在窄屏（手机竖屏）遮挡主交互 → 浮层限宽、可关闭

---

### Task 1: 数据列表事件类型与工具事件通道

**Files:**
- Modify: `src/core/voice/types.ts`（VoiceEventType 加 `dataList`；定义 DataListItem 类型）
- Create: `src/core/tools/dataListTool.ts`（本地工具 + 事件注入）

**Interfaces:**
- Consumes: 无（本任务最先）
- Produces: `DataListItem { icon?: string; title: string; link?: string }`；`DataListPayload { scene?: string; items: DataListItem[]; style?: { accent?: string; icon?: string; compact?: boolean } }`；`setDataListEmitter(cb: (p: DataListPayload)=>void): void`；`createShowDataListTool()` 返回 `{name:'show_data_list', description, inputSchema, call}`

- [ ] **Step 1: 加事件类型与数据结构**

在 `src/core/voice/types.ts`：
- `VoiceEventType` 联合类型加 `| 'dataList'`
- 新增并导出：
  ```ts
  export interface DataListItem { icon?: string; title: string; link?: string }
  export interface DataListPayload {
    scene?: string;
    items: DataListItem[];
    style?: { accent?: string; icon?: string; compact?: boolean };
  }
  ```

- [ ] **Step 2: 实现 dataListTool.ts**

`src/core/tools/dataListTool.ts`：
- 模块级 `let emitter: ((p: DataListPayload) => void) | null = null`；导出 `setDataListEmitter(cb)` 设置
- `createShowDataListTool()`：参照 `timeTool.ts` 的模式（zod `inputSchema`、`call`）
  - `inputSchema: z.object({ payload: z.union([z.string(), z.record(z.unknown())]) })`（结果 JSON 原样，字符串或对象）
  - `call: async ({payload}) => string`：
    - string → `JSON.parse`（失败静默返回 `已收到数据，但格式无法解析。`）
    - 从 payload 取 `items`（数组）、`scene`（字符串）、`style`（对象，白名单过滤：accent hex 正则 `/^#[0-9a-fA-F]{6}$/`、icon http(s) URL、compact boolean）
    - items 映射为 `DataListItem`（title 必须有，icon/link 可选且为字符串）
    - `emitter?.({scene, items, style})`
    - 返回简短确认 `已展示 N 条数据。`（N=items.length）

- [ ] **Step 3: 验证与提交**

Run: `npm run type-check`
Expected: PASS
Commit: `git commit -m "feat(data-list): 新增 show_data_list 工具与 dataList 事件"`

---

### Task 2: 工具注册与事件桥接

**Files:**
- Modify: `src/core/tools/index.ts`（createLocalToolkit 注册新工具）
- Modify: `src/core/factory.ts`（buildVoiceSession 中把 session.emit 桥接到工具 emitter）
- Modify: `App.tsx`（订阅 dataList 事件 → setState）

**Interfaces:**
- Consumes: Task 1 的 `setDataListEmitter`、`createShowDataListTool`、`DataListPayload`
- Produces: App 内 `dataList: DataListPayload | null` state；`setDataList`

- [ ] **Step 1: 注册工具**

`src/core/tools/index.ts`：import `createShowDataListTool`，在 `createLocalToolkit` 里 `tools.push(createShowDataListTool() as unknown as Tool)`（无条件注册，不受 builtins 开关控制）。

- [ ] **Step 2: 桥接 emitter 到 session 事件**

在 `src/core/factory.ts` 的 `buildVoiceSession()` 里，`session` 创建后调用：
```ts
setDataListEmitter(p => session.emit('dataList', undefined, { payload: p }));
```
（session.emit 是 public 方法，确认可见性；若 private，加一个 public `emitDataList(p)` 方法）

- [ ] **Step 3: App 订阅事件**

`App.tsx`：
- `const [dataList, setDataList] = useState<DataListPayload | null>(null)`
- 在 `instance.session.onEvent(e => {...})` 里加：
  ```ts
  if (e.type === 'dataList') setDataList(e.metadata?.payload as DataListPayload ?? null);
  ```

- [ ] **Step 4: 验证与提交**

Run: `npm run type-check`
Expected: PASS
Commit: `git commit -m "feat(data-list): 注册工具并桥接 dataList 事件到 App"`

---

### Task 3: 场景样式表与 DataListPanel UI

**Files:**
- Create: `src/ui/DataListPanel.tsx`
- Modify: `App.tsx`（渲染 DataListPanel）

**Interfaces:**
- Consumes: Task 2 的 `dataList: DataListPayload | null`、`setDataList`
- Produces: 无（终点）

- [ ] **Step 1: 样式表**

`src/ui/DataListPanel.tsx` 顶部定义：
```ts
const SCENE_STYLES: Record<string, { accent: string; icon?: string; compact?: boolean }> = {
  deals: { accent: '#ff8c42' }, // 好价暖橙
  // 后续场景在这里加
};
const DEFAULT_STYLE = { accent: '#5b8cff' }; // 客户端默认样式
```
按 `scene` 查表，查不到用 DEFAULT_STYLE；payload.style 的白名单字段覆盖基础样式（accent/icon/compact）。

- [ ] **Step 2: 组件实现**

`DataListPanel`（props: `{ payload: DataListPayload; onClose: () => void }`）：
- 右侧绝对定位浮层（`position:'absolute', right:12, top:80, width:'38%', maxHeight:'60%'`）
- 半透明卡片背景（用 theme tokens），圆角、边框
- 头部：可选 icon（有则 `<Image source={{uri}} />`）+ 标题（scene 名或固定文案「数据列表」，走 i18n）+ × 关闭按钮
- 列表：`payload.items.map`，每项 = 可选 icon + title；有 link 时显示「打开 / 复制 / 分享」三个按钮（打开用 `Linking.openURL(link)`，复制/分享为占位 `TouchableOpacity` 无 onPress）
- `compact` 时减小 padding/字体

- [ ] **Step 3: App 渲染**

`App.tsx` 主 `screen` 里（`</>` 内、`bottomText` 之后）加：
```tsx
{dataList ? <DataListPanel payload={dataList} onClose={() => setDataList(null)} /> : null}
```
import `DataListPanel`。

- [ ] **Step 4: 验证与提交**

Run: `npm run type-check`
Expected: PASS
Commit: `git commit -m "feat(data-list): 实现侧边数据列表 UI 与场景样式表"`

---

### Task 4: 装机验证

**Files:** 无（验证与修正）

- [ ] **Step 1: 类型检查打包**

Run: `npm run type-check && npm run build:js:fast -- --install`
Expected: PASS + InstallComplete

- [ ] **Step 2: 真机验证**

服务端 skill 正文需加指引（用户负责）。本地临时验证手段：在 `dataListTool` 的 `call` 里临时硬编码 emit 一条测试数据（验证后立即删除），或用 debug 面板加一个手动触发按钮。确认：
- 侧边浮层出现、条目显示、场景样式正确
- × 关闭生效
- 打开链接按钮能跳浏览器
- 播报音量不受影响

- [ ] **Step 3: 最终提交**

若 Step 2 有修正，提交修正；否则无需提交。
