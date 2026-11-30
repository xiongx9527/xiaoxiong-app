# 国际化与主题设置

## 国际化（i18n）

- 支持 `zh-CN` / `en-US`，默认中文。
- 所有 UI 文案集中在 `src/core/i18n/index.ts` 的 `DICT`，通过 `t(key, params?)` 取值，禁止在组件里硬编码文案。
- 切换：`setLocale(locale)`；持久化到 `storage`（键 `app.locale`）；组件用 `onLocaleChange()` 订阅刷新。
- 启动流程：`App.tsx` 的 `useEffect` 里先 `await initLocale()` 恢复偏好。
- 带参数示例：`t('hint.asr', { text: '你好' })` → `识别到：你好`。

新增语言步骤：
1. `Locale` 联合类型加值；
2. `DICT` 增加对应字典；
3. 设置面板的语言 chip 列表加入新值。

## 主题

- 两套主题：`dark`（默认，复刻现有 App 深色效果）与 `light`。
- 色值集中在 `src/ui/theme.ts` 的 `THEMES`，组件通过 `useTheme()` 取 `tokens` 与 `mode`，不写死颜色。
- 切换：`setTheme(mode)`；持久化到 `storage`（键 `app.theme`）；`useTheme()` 内部订阅切换。
- 启动：`initTheme()` 恢复偏好。

新增主题：在 `ThemeMode` 与 `THEMES` 增加一套 tokens，设置面板主题 chip 会自动遍历 `['dark','light']`，新增时同步扩展该数组。

## 持久化

`src/core/storage.ts` 优先使用 `@react-native-async-storage/async-storage`，未安装时退化为进程内存（偏好重启后丢失，但功能不崩）。这样骨架项目不强依赖原生存储模块。

## 设置入口

首页左上角齿轮 `⚙` 打开 `SettingsSheet`（Modal），可切换语言与主题；两个偏好立即生效并持久化。
