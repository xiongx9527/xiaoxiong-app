# xiaoxiong-app 协作约定

## 项目

React Native 0.88.1 bare 工程，iOS / Android 双端。JS 入口 `index.js`，原生模块名固定为 `xiaoxiongApp`（RN 组件注册名），不要与应用显示名混淆。

## 统一配置（重要）

`app.config.json` 是应用身份与品牌的**唯一事实源**，同时驱动 iOS 与 Android：

- `appId`：两端共用的应用 ID（iOS `PRODUCT_BUNDLE_IDENTIFIER` / Android `applicationId`）
- `displayName`：应用显示名（iOS `CFBundleDisplayName` / Android `app_name`）
- `branding`：logo、启动页 logo、背景色、文字色、标题/副标题
- `ios.teamId`：签名团队 ID
- `environments`：`dev` / `test` / `pro` 三套环境，可覆盖 `appId`、`displayName`、`exportMethod` 等；由 `APP_ENV` 选择，默认 `dev`（开发；正式版用 `APP_ENV=pro`）

环境切换示例：

```bash
APP_ENV=dev npm run config:sync     # 生成 com.xiaoxiong.app.dev / 小熊助手·开发
APP_ENV=test npm run config:sync    # 生成 com.xiaoxiong.app.test / 小熊助手·测试
APP_ENV=pro npm run config:sync     # 生成 com.xiaoxiong.app / 小熊助手
```

注意：切换环境后 Bundle ID 变化，设备上是不同 App，数据不共享。

**不要直接编辑下列生成产物**，改 `app.config.json` 后执行同步：

```bash
npm run config:sync     # 写入所有原生文件与图标资源
npm run config:check    # 检查是否一致（CI 用）
```

同步脚本 `scripts/sync_app_config.py` 覆盖的落点：

- iOS：`project.pbxproj`（bundle id / 签名 / 版本）、`Info.plist`、`SceneDelegate.swift`、`LaunchScreen.storyboard`、`Images.xcassets/AppIcon.appiconset`、`Images.xcassets/LaunchLogo.imageset`
- Android：`app/build.gradle`（applicationId / 版本）、`AndroidManifest.xml`、`values/strings.xml`、`values/styles.xml`、`MainActivity.kt`、`res/mipmap-*`、`res/drawable*`

可用环境变量临时覆盖本次生成（不写回配置文件）：`APP_ID`、`APP_DISPLAY_NAME`、`APP_VERSION`、`APP_BUILD_NUMBER`、`IOS_TEAM_ID`。

## 更换品牌素材

把新图放进 `branding/`（默认 `icon.png` 1024×1024 不透明、`splash-logo.png` 透明 PNG），或在 `app.config.json` 里改 `branding.icon` / `branding.splashLogo` 路径，然后：

```bash
npm run config:sync
```

脚本会自动生成两端所有尺寸的图标与启动页资源。

批量换图标也可直接用（会替换 `branding/` 源图并重生成两端全部资源）：

```bash
npm run brand:replace -- /path/to/new-icon.png [可选：/path/to/new-splash-logo.png]
```

## KWS 本地模型

`assets/models/kws/` 是 KWS 模型的唯一来源（来自 `app-product/xiaoxiong-app/native/kws/vendor/sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01`），唤醒词已从「小熊小熊」改为「你好小熊」（与 `src/core/i18n/index.ts` 的 `kws.keyword` 一致）。同步脚本会把模型复制到：

- `ios/xiaoxiongApp/kws/`（已加入 Xcode Resources 文件夹引用）
- `android/app/src/main/assets/models/kws/`

ASR / LLM / TTS 均走 API，不需要本地模型；`llama.rn` 因无实际使用已从依赖中移除。

## 静态提示音资源（按平台隔离路径）

`assets/sounds/` 的中英文安抚音（唤醒「我在」、还在吗、再见、让我想想等）由 `src/core/audio/sootheSounds.ts` 播放。候选路径必须按平台隔离：

- **Android**：`asset:/sounds/<file>` 可用（`react-native-sound` 用 `assets.openFd` 读取）。
- **iOS**：**绝不能**把 `asset:/` 路径传给 `RNSound.prepare`——iOS 用 `NSURL` 解析这个非法 scheme 会在原生层抛 `NSException`（`getCharacters:range:` 越界），直接 SIGABRT 崩溃，且不是回调 error，`tryNext` 兜底接不住。iOS 只用 `${Paths.bundle.uri}/sounds/<file>` 和 `${Paths.bundle.uri}/assets/assets/sounds/<file>`。
- `candidatePaths()` 已用 `Platform.OS === 'android'` 控制 `asset:/` 候选；新增提示音或候选路径时保持这个隔离。
- **Android 快构重打包必须保持 mp3 为 STORED**（2026-12-08 实测）：`build-android-fast.sh` 若用 `zipfile.ZipFile(tmp, 'w', ZIP_DEFLATED)` 重打包，会把 release 包里 STORED 的 mp3 压成 Deflate；`react-native-sound` 走 `AssetManager.openFd()` 只能读未压缩条目，结果所有提示音 `LOAD-ERR -1` 静默不播。脚本已改为 `writestr(item, data)` 沿用原 `compress_type`，并对 `assets/sounds/*.mp3` 强制 `ZIP_STORED`（即使源包已被旧版压坏也能自纠正）。验证：`unzip -v apk | grep sounds/greeting_zh.mp3` 应显示 Stored，`compress_type=0`。
- 诊断音效问题：release 包里 `console.log` 不转发到 syslog，用 `console.error`（`idevicesyslog` 里按 `JSERR` 搜）才能看到 JS 日志；Android 可用 `adb logcat | grep ReactNativeJS` 看临时加的 `console.log`。

## 背景图与缩略图（2026-12-06）

- **小熊头像功能已完全移除**：设置页无「小熊头像」入口、光球不再显示自定义头像图片（`src/core/orbConfig.ts` 已删）、恢复默认光球动画。不要再加回。
- 背景图存储用 **data URI + AsyncStorage**（`src/core/bgConfig.ts`）。**不要改成 file:// 落盘**——iPad 真机上写入失败导致选图后缩略图不显示。
- 缩略图闪动根因不是存储方式，是**父组件重渲染**（debug 定时器等）让 Image 的 `source={{uri}}` 每次都是新对象 → RN 重复加载。解决：`bgConfig` 的 `useBgImage()` 响应式 hook + `SettingsSheet` 的 `BgThumb = memo()` + `useMemo` 稳定 source。改这块时保持这套机制。
- 纯色模式也叠一层淡主题渐变（`rgba(accent,0.14)`），避免深色底发黑。
- 设置页选图用 `ImagePicker` 的 `quality: 0.4` 压缩控制体积（不选 width/height——新版 ImagePicker 不支持这两个参数）。

## ASR / TTS 的 WS 连接复用（duplex）

服务端 `/voice/v1/ws/inference`（文档 `https://25946kt718.goho.co/docs/ws`）是**长连接、可复用**：

- `task-started` 固定回 `streaming:"duplex"`；`task-finished` / `task-failed` **都不关闭连接**，可在同一连接上用**新 `task_id`** 连续发下一个 `run-task`。
- 服务端所有响应 header **都回传 `task_id`**，客户端按它做严格迟到隔离。
- 「duplex」指信道全双工（上下行同时），**不是并发多 task**——同一连接同一时刻只能跑一个 task。
- 客户端因此**不能每轮 close+新建 WS**（每轮握手 0.5~1s，音频进 pending 时序混乱，表现为「重新唤醒第一句顺、后续识别不了」）。

实现约定：

- **ASR**（`src/core/voice/adapters/streamingAsr.ts`）：单连接多轮。每轮 `startTurn()` 发新 `run-task` + 等 task-started；中断用 `abortTurn()` 不关连接；`finish()` 幂等；`task-finished` 只在 `finish()` 在途时上报，靠 `task_id` + turnGen 隔离上一轮迟到消息。插话 `transcribeSegment()` 仍用独立实例，严禁主实例调用。
- **TTS**（`src/core/voice/adapters/ttsConnPool.ts`）：N=6 连接池保留多段并行合成（2026-12-09 从 3 调到 6）。每段借一条连接，合成完成后 `release()` 归还；失败/超时走 `invalidate()`（关连接，因为服务端仍可能迟到推帧）；`ApiTts.stop()` 调 `invalidateTtsPool()` 作废在途。`streamingTts.ts` 是薄包装。
  - **懒创建 + 空闲回收，不是常驻 6 条**：`poolSize=6` 只是默认上限（可在设置页改），`acquire()` 里只有 `all.size < poolSize` 才 `newConn(url)`，来几段并发就开几条（默认最多 6）。`release()` 归还时若有等待者就 FIFO 直接转交，否则标记 idle 放回 `free` 并挂空闲定时器（`idleCloseMs` 默认 60s），到时没人用就 `destroy()` 关掉。没有"核心/常驻连接数"，`stop()` 调 `invalidateAll()` 立即全关。
  - **排队上限与超时**：池子占满时进 `waiters` 队列（FIFO），`acquireTimeoutMs` 默认 15000（原 5s 太短，冷握手 + 长文本合成常 >5s，会误判超时误走兜底）；`maxWaiters` 默认 6 硬上限——排队满就 `acquire()` 直接返回 `null` 走 HTTP 兜底，不让等待者无限堆积。
  - **四个参数可在设置页调整（2026-12-09）**：`src/core/ttsConfig.ts`（参照 `vadConfig.ts` 的持久化 + 订阅模式）管理 `poolSize` / `acquireTimeoutMs` / `maxWaiters` / `idleCloseMs`，存储 key 为 `app.tts*`，App 启动时 `loadTtsConfig()` 加载，设置页「语音合成」分组可改（中英 i18n）。`acquire()` 每次读 `getTtsConfig()` 所以改动即时生效，已建立的连接不被强制重建；`idleCloseMs` 在下一次 `release()` 生效。单测 mock 配置覆盖四种参数变化，10/10 通过。
  - **播报断尾根因（2026-12-09）**：一次 LLM 吐 5 段并行，旧池子 3 → 2 段排队 5s 超时 → 走 HTTP 兜底 → 两段兜底 WAV 用 `Date.now()` 同名互相覆盖 → `play-FAIL` 断尾。三处修复：池子 3→6（5 段不排队）、超时 5s→15s、兜底临时文件名加随机后缀（`tts-http-*` / `tts-stream-*`）。诊断日志 `[TTS-DIAG]` 留在代码里（release 不转发 console.log，Android 用 `adb logcat | grep ReactNativeJS` 看）。
  - **"前面的都不播报/从中间开始"（2026-12-09 二/三轮实测）**：池子扩到 6 后不再排队超时，但新一轮复用上一轮归还的连接时前几段全部 `synth-WS-FAIL->HTTP '流式 TTS 建连超时'` → HTTP 兜底 `play-FAIL`，听感是「从中间开始播报」甚至整轮不播。日志实锤：`wait-onopen ... readyState=3 ... OPEN=1`、`openTimer-FIRE ... readyState=3, started=false`。**根因**：服务端会主动关闭长连接（`readyState=3` CLOSED），而 `lease()` 清掉 `onclose`，客户端不知情，死连接一直留在 `free` 池被复用；借出后等一个永不会触发的 onopen → 8s 超时。`WebSocket.OPEN` 常量本身正常（=1），不是常量问题。**修复**：`acquire()` 借出前校验 `ws.readyState === 1`，非 OPEN 直接 `destroy` 重建，并清理 `all` 里非 busy 的死连接；`streamingTts.ts` 对 CLOSED 立即失败走兜底，不再干等 8s。诊断日志 `run-task-reuse / wait-onopen / conn-CLOSED / task-started / msg-drop / openTimer-FIRE`。教训：连接池必须校验归还连接是否存活，不能只依赖 `onclose` 回调（会被 lease 清掉）。
    - **验证结果（2026-12-09）**：修复后连测 6 轮（09:56~10:00，段数 2/5/5/5/3/1）全部 `play-OK` + `speechDone`，0 个 `play-FAIL` / `openTimer-FIRE` / `synth-WS-FAIL->HTTP`；日志全部 `readyState=0`（新建），证明死连接被正确销毁重建。日志：`docs/diagnostics/2026-12-09-tts-closed-fix-verify.log`。代价：连接不再跨轮复用（服务端会主动关），每轮新建握手约 0.3~0.5s，可接受。
- **VoiceSession**：`ensureStreamingAsr()` 连接活着就复用、死了才重建；各入口用 `openAsrTurn(force?)`；成功定稿只 `finish()` 不 close；HTTP 兜底保留独立实例。
- TTS 改动涉及音量红线（WAV 头重写、淡入淡出逻辑必须保持原样），改完确认播报音量正常。

## 数据报表展示（2026-12-06，仿 app-product）

- 系统工具 **`show_data_report`**（`src/core/tools/dataReportTool.ts`）由 LLM 调，把 `columns/rows/chartType/title` 原样传入；客户端 emit `dataReport` 事件，`App.tsx` 在**光球下方**渲染 `DataReportPanel.tsx`（不是右侧浮层）。
- **`show_data_list` 已恢复**（`src/core/tools/dataListTool.ts`），专供**侧边列表 + 打开/复制链接**场景（好价 `smzdm-shopping`），`DataListPanel` / `SidePanel` 同时保留。问数报表仍走 `show_data_report`，不要用 `show_data_list` 显示报表。
- `show_data_list` 的 payload **`title` 由 skill 动态传入**（如「今日好价 · 耳机」），客户端 `DataListPanel` 显示 `payload.title ?? payload.skillName ?? 兜底「数据列表」`——skill 不传就只能显示兜底文案。追问列表标题走 `show_data_report` 的 `followUpsTitle`。
- skill 正文由服务端维护；`docs/superpowers/specs/` 下有可整篇替换的全文：`2026-12-06-show-data-report-skill.md`（问数）、`2026-12-06-smzdm-shopping-skill.md`（好价）。
- **图表三种全部自绘**（`src/ui/DataReportPanel.tsx`）：
  - column：自绘 `VerticalColumnView`（竖向柱 + y 轴刻度 + 柱顶数值 + x 标签）
  - bar：自绘 `HorizontalBarView`（横向条，数值贴条形尾部跟着走）
  - line：SVG 自绘 `LineChartSvg`（线宽 3 + 白色点，数据点上方显示数值）
  - **弃用 chart-kit 的 BarChart**：深色主题下会画黑底且与另两种风格不一致。`react-native-chart-kit` 依赖仍在 package.json（历史遗留）但图表渲染不再用它。
- 三种图表数值样式统一：字号 11 + 普通文字色 `c.text`。多 Y 系列时显示图例（色块 + 指标名，如平均分/最高分/最低分）。
- 数据模型仿 app-product：chart 第一列 x、其余全数值列 y；`chartType` 仅 column/bar/line，pie/无数值 y 回退明细表；纯函数在 `src/core/report/chartModel.ts`。
- 报表与数据列表**互斥**：收到 `dataReport` 自动清 `dataList`，反之亦然（App.tsx 两处 onEvent 都做了）。
- 追问（`followUps`）**内嵌在报表里**（不是侧边 DataListPanel），点条目先弹确认框、确认后关页面并提交问题（首页与历史详情共用 `confirmFollowUp`）；报表/列表可收缩成小球（报表球主题色 `▥`、列表球暖橙 `☰`，都靠右），详情页用 `noCollapse` 禁收缩、`hideFullscreen` 隐藏 ⛶。
- 数据模型：报表不跨轮（新一轮 `asr.final` 清空 dataReport）。不碰音频链路（音量红线）。

## 历史对话（2026-12-10 更新）

- **持久化**：`src/core/storage/sqliteBridge.ts`（expo-sqlite，`xiaoxiong.db`）的 `chat_history` 表存 role/content/created_at/payload。`VoiceSession` 在识别/回答时写入，报表/列表 payload 在 `emit('dataReport'/'dataList')` 时暂存到 `pendingMediaPayload`，随 assistant 回复一起落库（事件顺序：payload 早于回复存库，不能在 App 层 attach）。followUps 在 payload 内一起存库。
- **LLM 回复合并**：`onSentence` 逐句累积到 `pendingAssistantText`，结束时合并存一条（不逐句存）；超时也把已吐的字合并存一条并标记 `[回答超时]`。
- **入口**：首页右上角「+」菜单里的「历史对话」（带 tab，默认所有会话）；设置页「历史对话」Group 的「所有会话 ›」入口（隐藏 tab，只显示所有会话）。曾经的左侧常驻侧栏、显示开关均已移除。
- **历史页** `src/ui/HistoryDrawer.tsx`：Modal 内两个 tab「当前会话 / 所有会话」（设置页入口可 `hideTabs`）。两者都支持关键词搜索；所有会话支持时间筛选（近 1/3/7 天 / 全部，状态 `daysFilter`）、向上滑到顶部加载更早的分页（每页 30 条，用 `onContentSizeChange` 保持滚动位置）；每次打开默认滚到最新。时间筛选替代了原先设置页的「显示天数」。
- **历史详情**：与首页小圆球共用 `DataDetailView`（`src/ui/DataDetailPage.tsx`，无 Modal 版），必须放在同一个 Modal 内切换（iOS 两个 Modal 快速 present/dismiss 会崩）。历史详情也显示追问列表并支持追问：App 传 `onSelectQuestion={confirmFollowUp}`（带确认框、关页面、提交问题）。`DataReportPanel` 的 `onSelectQuestion` 不传时追问区不渲染（不要传空函数占位——truthy 会错误显示但点了没反应）。
- **设置页「历史对话」Group**：仅「所有会话 ›」入口 + 清除历史（清除所有/一周/一月/清理保留天数前，红色按钮一行）；显示天数开关已去掉（历史页有时间筛选）。
- **Hooks 规则**：`DataListPanel` / `DataReportPanel` 的 `if (collapsed) return` 必须在所有 hooks 之后——否则收缩切换时 hooks 数量变化会崩（实测崩溃）。

## 版本与更新说明（2026-12-06）

- 版本号在 `app.config.json` 的 `version`（手动改）。GitHub 仓库 `xiongx9527/xiaoxiong-app` 已设为 **public**（匿名可访问 Releases API）。
- 设置页「应用信息」组：环境、版本、更新说明。**环境行始终显示**（dev/test/pro 都显示，文案走 i18n `settings.envDev/envTest/envPro`），pro 显示「正式 (pro)」。`APP_ENV` 来自 `src/config/index.ts` import 的 `app.json`，快构前必须按 `APP_ENV` 写回 `app.json`，否则 iOS 快构留下的 pro 会混进 dev 包。版本行有「获取最新版本」按钮，手动检查 GitHub Release，有新版本显示标记。
- 更新说明弹窗拉 `https://api.github.com/repos/xiongx9527/xiaoxiong-app/releases`，**pro 只显示正式版、dev/test 只显示 prerelease**（环境隔离）。
- `npm run deploy -- <平台> github [dev|test|pro]`：tag 按环境加后缀——pro `v1.0.0`、dev `v1.0.0-dev`、test `v1.0.0-test`（后两者 `--prerelease`）。`GITHUB_TAG` 可覆盖基础 tag。

## VAD 与 LLM 超时（2026-12-06）

- VAD 设置合并：`src/core/vadConfig.ts` 只保留「灵敏度」一个档位（low/medium/high），一档决定 margin/底噪倍数/阈值下限三元组；原「底噪倍数」「音量下限」两个设置已删（功能重叠）。分组名「语音检测(VAD)」改为「语音检测」。
- LLM 两层超时都是 30s：上层 `Promise.race`（`llmTimeoutMs`）和底层 `xhr.timeout`。超时提示（红字 + 语音）**前置**，不等数据抢救。
- 超时数据抢救：`RnChatModel` 在 abort/ontimeout 回调调 `rescue()`，把 `xhr.responseText` 未解析部分 + `lineBuffer` 残留半行解析入队；`VoiceSession` 超时 catch 等最多 1.5s 让 rescue 数据吐完再存历史，保证数据完整。
- 闲聊不误触发问数：`matchSkillsByText` 统计问题与 skill 的 `name + description` 的 bigram 重合数，**只取重合数最高的 skill**（并列保留；2026-12-10 从「≥1 即命中」改为「取最优」，消除「用 askdata 查」多命中把无关正文注入 prompt）；闲聊不命中由 systemPrompt 兜底（直接回答不调工具/不读 skill）。服务端 `/skills` 的 `askdata-query` description 已补口语关键词（多少/班/单/订单/各年级等）。排查见 `docs/MCP_REMOTE_SKILL.md`「问数实现与命中排查」。

## 构建 / 安装 / 发布 / 撤销脚本

```bash
# 构建（full 完整构建；fast 仅重打 JS 并编译 Hermes 字节码，需先完整构建过一次）
npm run build -- ios|android|all [full|fast]   # 默认 all + full，也可用 --mode=fast
npm run build:fast -- android                  # 等价于 build -- android fast
npm run build:ios:fast                         # 等价于 build -- ios fast
npm run build:android:fast                     # 等价于 build -- android fast

# 装机（语义是 install，不要用 deploy 装机）
npm run install -- ios|android|all             # 默认 all，支持 USB 与 Wi-Fi
npm run install:build -- android               # 构建 + 装机一步到位（默认 dev）

# 发布（github 支持 dev/test/pro；appstore / market 仅 pro）
npm run deploy -- ios|android|all github [dev|test|pro]  # 默认 dev，tag 按环境隔离
npm run deploy:build -- android github dev             # 强制构建 + 发布（覆盖 DEPLOY_SKIP_BUILD）
npm run deploy -- ios appstore pro
npm run deploy -- android market pro
npm run deploy:appstore                         # App Store Connect
npm run deploy:market                           # Android 应用市场
npm run deploy:github                           # GitHub Release

# 撤销 / 回滚（高风险，默认要求输入 yes；--dry-run 只预览，不执行真实操作）
npm run unpublish -- github [tag] [--dry-run] [--yes]   # 删 GitHub Release + 本地/远端 git tag
npm run unpublish -- appstore [tag] [--dry-run]         # 平台 API 限制，给指引；可配 ASC_UNPUBLISH_URL
npm run unpublish -- market [tag] [--dry-run]           # 可配各市场 UNPUBLISH_URL
npm run rollback -- ios|android|all github|appstore|market [tag] [--dry-run] [--yes]  # 从 Release 下载旧产物重发
```

底层脚本：

- `scripts/build.sh [ios|android|all] [full|fast]`：统一构建入口。full（默认）分发到 `build-ios-ipa.sh` / `build-android-apk.sh`；fast 分发到 `build-js-fast.sh`（iOS）/ `build-android-fast.sh`（Android），重打 JS 后**必须编译成 Hermes 字节码**（release 包内 bundle 是 Hermes，直接塞纯 JS 会崩），复用已有原生包，需先完整构建过一次。也可用 `--mode=fast`。快构用的 `hermesc` 来自 `hermes-compiler`，已在 devDependencies 显式声明 `260318099.0.5`（与 RN 0.88.1 传递依赖同版本，npm 会去重）。
- `scripts/build-android-fast.sh`：Android 快构，构建前按 `APP_ENV` 写回 `app.json` 的 `env`/`displayName`（避免环境错乱），JS 经 `hermesc -emit-binary` 编译后替换 APK 内 `assets/index.android.bundle`，音频按 `raw/assets_sounds_X` → `assets/sounds/X` 映射替换并重打包为**STORED**（否则提示音全不播，见「静态提示音资源」），再重新签名（本地用 debug.keystore，正式发布可用 `ANDROID_KEYSTORE_*`）。release 包启用了资源缩减，图片被混淆成 `res/-B.png`，**新增/修改图片资源无法按名替换，必须 full 构建**
- `scripts/install.sh [ios|android|all] [iOS设备UDID] [--build]`：iOS 用 `devicectl`（USB 或已配对 Wi-Fi 设备；`IOS_DEVICE_UDID` / `IOS_DEVICE_NAME` 指定）；Android 用 `adb`，支持 `ANDROID_SERIAL=IP:5555`、`ANDROID_DEVICE_IP` 或 `INSTALL_WIRELESS=1` 自动 tcpip。`--build` / `-b`（或 `INSTALL_BUILD=1`）先构建再装，构建环境跟安装一致（默认 dev），不传则只装已有产物
- `scripts/deploy.sh [ios|android|all] [github|appstore|market] [dev|test|pro] [--build]`：**仅发布入口**（不装机；装机用 `install.sh`），默认目标 `github`，第三个参数（或 `DEPLOY_ENV`）选环境，**默认 dev**，Release 构建。`--build` / `-b` 强制构建（覆盖 `DEPLOY_SKIP_BUILD=1`）；发布默认本身就会构建。`appstore` / `market` 只允许 pro；`github` 三个环境都可以。`appstore` 需要 `APPSTORE_API_KEY_ID` / `APPSTORE_ISSUER_ID`；`market` 需要 `ANDROID_KEYSTORE` 等正式签名变量；支持多市场，`ANDROID_MARKET=google-play,huawei,xiaomi` 逗号分隔，每个市场可用 `ANDROID_MARKET_<大写名>_UPLOAD_URL` / `_TOKEN` 单独配置，或用 `ANDROID_MARKET_UPLOAD_URL` / `ANDROID_MARKET_TOKEN` 通用配置；Google Play 走 `GOOGLE_PLAY_JSON_KEY` + fastlane。
  - **GitHub 发布按环境隔离**：tag 自动加环境后缀——pro=`v1.0.0`（正式 Release），dev=`v1.0.0-dev`、test=`v1.0.0-test`（标记 `--prerelease`）；`GITHUB_TAG` 可覆盖基础 tag。需已登录 `gh`。这与 App 内更新说明的环境隔离对应（pro 看正式版，dev/test 看预发布）。可用 `DEPLOY_SKIP_BUILD=1` 复用已有产物。
- `scripts/unpublish.sh [github|appstore|market] [tag] [--dry-run] [--yes]`：撤销发布。github 完全自动化（删 Release + 本地/远端 tag）；appstore / market 因平台无公开下架 API，默认给出手动指引，可通过 `ASC_UNPUBLISH_URL` / `ANDROID_MARKET_<市场>_UNPUBLISH_URL` 接入自定义下架接口。默认要求交互确认，`--yes` 跳过确认，`--dry-run` 只预览。
- `scripts/rollback.sh [ios|android|all] [github|appstore|market] [tag] [--dry-run] [--yes]`：从 GitHub Release 下载指定 tag 的产物，复制到 build 目录后用 `DEPLOY_SKIP_BUILD=1` 重新发布。Release 中没有对应平台产物会警告跳过。

也可以直接调用单端脚本：`npm run build:ios:ipa`、`npm run build:android:apk`、`npm run install:ios`、`npm run install:android`、`npm run install:build:ios`、`npm run install:build:android`、`npm run unpublish:github`。

注意：`npm run build:ios` / `npm run build:android` 是历史命令，只把 bundle 打到 `/tmp`（不产出 ipa/apk）；完整打包请用 `build:ios:ipa` / `build:android:apk`。`deploy:appstore` / `deploy:market` 已内置 `pro`（这两个目标只允许 pro），`deploy` / `deploy:github` 默认 dev。

**iOS 打包安装优先用快构**（务必先看这条，别默认走完整构建）：
- 日常只改 JS / 资源（含 MCP、国际化、oauth 等）时，`npm run build -- ios fast` 或 `npm run build:ios:fast` 一步打包，`--install` 可由 `build:js:fast -- --install` 完成，实测约 13s + 21s。脚本重打 JS 后**编译成 Hermes 字节码**再替换 `build/ios/xiaoxiongApp.xcarchive` 里已有 `.app` 的 `main.jsbundle`（完整构建的 .app 里是字节码，塞纯 JS 会崩），跳过 xcodebuild。
- 仅当**原生代码或原生配置变了**（如 native 模块、podspec、`Info.plist`、签名、`app.config.json`）才走完整构建 `SKIP_POD_INSTALL=1 npm run build:ios:ipa`（实测 7 分钟，完整重编所有 Pods），再 `ios-deploy -b build/ios/export/xiaoxiongApp-<版本>[-<环境>].ipa -i 9b1d0ccbaa83186e870714982b75822a21035075`。
- 判断能否用快构：对比 `build/ios/xiaoxiongApp.xcarchive` 的归档时间之后有没有原生代码提交；只有 JS 提交就直接用快构。快构前提是归档 `.app` 存在且原生未变。
- **三环境共存（需先解签名约束）**：改 bundle id 必须有**对应环境的 provisioning profile**（Apple 签名，本地改不了）。快构只换 JS bundle（Hermes 字节码）、不跑 xcodebuild，无法生成新 profile——若强行改 bundle id 会装不上（`0xe8008015: A valid provisioning profile for this executable was not found`）。
  - **默认快构保持归档原生身份**：脚本从 `embedded.mobileprovision` 读出归档实际 bundle id，并把 `app.json` 的 `env` 校正为对应环境，bundle id / 显示名 / scheme / 签名都跟归档走，只换 JS bundle（Hermes 字节码）。这样日常秒级快构始终可安装。
  - **要三环境同机共存**：先在 Xcode → Settings → Accounts 登录 Apple ID（团队 `Z2T699MM6K`），让 Xcode 能自动生成各 bundle id 的 profile；然后对每个环境跑一次完整构建 `APP_ENV=dev|test SKIP_POD_INSTALL=1 npm run build:ios:ipa` 生成带对应 profile 的归档；之后 `IOS_OVERRIDE_BUNDLE_ID=1 APP_ENV=dev npm run build:js:fast -- --install` 才会覆盖成 `.dev` 并安装成功。注意切换归档会覆盖上一份，三环境要同时装需各自保留归档。
  - 归档 `.app` 初次完整构建时是 pro 的；快构不跑 `config:sync`。**两端统一环境必须显式传同一个 `APP_ENV`**——Android 完整构建默认 dev，快构默认跟随归档，曾因此两端包名不一致。
- **OAuth redirect_uri 按环境隔离（规范方案）**：服务端 `oauth_authorize_url(redirect_uri)` 与 `oauth_exchange_code(code, redirect_uri)` 均接受且要求 redirect_uri 一致（2026-12-07 MCP 文档更新）。客户端 `getOAuthCallbackUrl()` 按 `APP_ENV` 生成 `xiaoxiongapp-{env}://oauth/callback`，两处工具调用都传它——不要改回客户端改写 URL 的猜测方案。Android scheme 由 `sync_app_config.py` 按 `APP_ENV` 写 `AndroidManifest.xml`。
- **MCP 端点可在设置页配置**：`app.config.json` 里 `mcp.path`（如 `/mcp/`）是路径，**host 取 API_BASE**（所有 ASR/LLM/TTS 共用），不要写完整 URL。`src/core/mcpConfig.ts` 持久化覆盖 path（AsyncStorage），留空=使用默认；设置页「MCP配置」组可填 path / 用「获取实例」拉 `GET /mcp/instances` 选实例（自动拼 `/mcp/{slug}/`）/ 保存重连。`config/index.ts` 构造 `config.mcp.url = API_BASE + path`（兼容外部注入的完整 url）。`initRemoteMcp` 用 url 字符串检测变化并自动重建会话（不要用 cfg 对象引用做幂等判断，每轮是新对象）。客户端目前只实现 Streamable HTTP，SSE 未实现。
- **API Key 在设置页配置**：`src/core/apiKeyConfig.ts` 存 SecureStore（敏感信息不落明文 AsyncStorage），留空=使用编译时注入的默认值。设置页「账号安全」组可填 API Key + 清除授权（OAuth token）。`getApiKey()` 优先读运行时覆盖值，改完对所有接口即时生效。
- **设置页分组顺序（2026-12-10 更新）**：通用设置 → 唤醒设置 → 语音检测 → MCP配置 → 思考回答 → 语音合成 → 历史对话 → 账号安全 → 缓存管理 → 应用信息 → 其他设置（最后）。「显示历史对话」开关已移除（历史并入右上角「+」菜单）；MCP「初始化」按钮与「清理全部缓存」同款样式（透明底红字铺满）；「保留天数/显示天数」开关整个去掉（历史页内已有时间筛选）。历史对话分组有「所有会话 ›」入口。除「其他设置」内按钮外，各分组默认收起；新增分组注意别插错位置。文案走 i18n（新 key 中英文双补，不要硬编码中文）。
- **其他设置组两个按钮**：左边「重启应用」、右边「恢复默认」（文案 `settings.restartApp` / `settings.resetDefault`），都红色、中间竖线分隔。重启按钮先弹确认框（`settings.restartAppConfirm`）；Android 用 `react-native-restart`（`ProcessPhoenix` 真重启进程，release 有效），iOS release 下 `RCTTriggerReloadCommandListeners` 不生效，只弹「请重启应用使设置生效」提示。新增该原生模块后两端都需完整构建一次（Android gradle 自动链接、iOS 完整构建脚本 `build-ios-ipa.sh` 会自动 pod install：`bundle check` 通过时走 `bundle exec pod install`，否则用 `POD_BIN` 绝对路径（默认 `/Users/xiongxiao/.gem/ruby/2.6.0/bin/pod`，本机 `pod` 不在 PATH）。**不要加 `RUBYOPT=-rlogger`** 去修系统 pod 的 `Logger` 未定义错误——会预加载系统 logger 1.3.0，与 Gemfile 要求的 logger 1.7.0 冲突导致 `Gem::LoadError`；用 `bundle exec pod` 即可）。恢复默认走 `resetAllSettings()` 清 `app.*` 偏好后提示重启。
- Android 只打真机架构：`android/gradle.properties` 的 `reactNativeArchitectures=armeabi-v7a,arm64-v8a`，**不要加回 x86/x86_64**（模拟器架构，白占 63MB）。Android `.so` 在 APK 里是 Stored 不压缩（系统要求 mmap），所以包比 iOS 大是平台机制，不是打包失误。
- 安装用 `ios-deploy`，不要用 `npm run install:ios`（devicectl 不认旧 UDID，实测报 `The specified device was not found`）。

产物命名：`xiaoxiongApp-<版本>[-<环境>].ipa` / `xiaoxiongApp-<版本>[-<环境>].apk`（pro 不带环境后缀，dev/test 带）。例如 dev 版：`build/ios/export/xiaoxiongApp-1.0.0-dev.ipa`、`build/android/xiaoxiongApp-1.0.0-dev.apk`。完整环境变量清单见 `.env.example`，常用的有：

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `APP_ENV` | 环境 dev / test / pro | `dev` |
| `APP_ID` / `APP_DISPLAY_NAME` / `APP_VERSION` / `APP_BUILD_NUMBER` / `IOS_TEAM_ID` | 覆盖 `app.config.json` 的本次生成值 | 配置文件 |
| `SCHEME` / `IOS_CONFIGURATION` / `IOS_SDK` / `EXPORT_METHOD` / `EXPORT_OPTIONS_PLIST` | iOS 构建 scheme / 配置 / SDK / 导出方式 | `xiaoxiongApp` / `Release` / `iphoneos` / 环境配置 / 自动生成 |
| `IOS_WORKSPACE` / `IOS_ARCHIVE_PATH` / `IOS_EXPORT_DIR` / `IPA_NAME` | iOS 路径覆盖 | `build/ios/...` |
| `POD_BIN` / `SKIP_POD_INSTALL` / `XCODEBUILD_FLAGS` | CocoaPods 路径、跳过 pod install、追加 xcodebuild 参数 | 系统 pod / `0` / 空 |
| `IOS_DEVICE_UDID` / `IOS_DEVICE_NAME` / `IPA_PATH` | iOS 安装目标与 IPA 路径 | 自动检测 / 默认产物 |
| `ANDROID_HOME` / `ANDROID_SDK_ROOT` | Android SDK 路径 | 未设置（依赖 local.properties） |
| `BUILD_FORMAT` / `ANDROID_TASK` / `GRADLE_FLAGS` / `APK_OUTPUT` / `APK_PATH` / `ANDROID_SERIAL` / `ANDROID_DEVICE_IP` / `INSTALL_WIRELESS` | Android 产物格式、任务、Gradle 参数、路径、USB/Wi-Fi 设备 | `apk` / `assembleRelease` / `--no-daemon` / 默认产物 |
| `ANDROID_KEYSTORE` / `ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_ALIAS` / `ANDROID_KEY_PASSWORD` | Android 正式签名（deploy market/pro 必需） | 未设置（本地回退 debug.keystore） |
| `APPSTORE_API_KEY_ID` / `APPSTORE_ISSUER_ID` | App Store Connect 上传 | 未设置 |
| `ANDROID_MARKET_UPLOAD_URL` / `ANDROID_MARKET_TOKEN` / `GOOGLE_PLAY_JSON_KEY` / `ANDROID_TRACK` | 应用市场上传 | 未设置 |
| `ASC_UNPUBLISH_URL` / `ASC_TOKEN` / `ASC_APP_ID` | App Store 撤销发布（未配置则给手动指引） | 未设置 |
| `ANDROID_MARKET_UNPUBLISH_URL` / `ANDROID_MARKET_<市场>_UNPUBLISH_URL` | 应用市场撤销发布（未配置则给手动指引） | 未设置 |
| `DEPLOY_SKIP_BUILD` / `INSTALL_BUILD` | 跳过构建复用产物 / install 先构建再装 | `0` / `0` |
| `GITHUB_TAG` / `GITHUB_RELEASE_TITLE` | GitHub Release | 未设置 |

脚本会读取当前 shell 环境变量；如需从 `.env` 文件加载，先 `source .env`（或由 IDE/CI 注入）。

## iOS 打包细节

`build-ios-ipa.sh`：同步配置 → `pod install` → `xcodebuild archive`（自动签名、自动登记设备）→ 提取描述文件 → `exportArchive` → 校验签名。

网络无法下载 GitHub release 产物时，设置 `USE_LOCAL_SHERPA=1`：脚本会调用 `scripts/patch-sherpa-local.sh`（需设置 `SHERPA_XCFRAMEWORK_ZIP` 或 `APP_PRODUCT_ROOT`，不写死本机路径），把 `SHERPA_XCFRAMEWORK_ZIP` 指定的静态框架包解压到 `build/ios/vendor/`，并改写 `node_modules/@siteed/sherpa-onnx.rn` 的 podspec 改用该 xcframework。若 `pod install` 卡在 `repo.reactnative.dev` 的大包下载：设置 `RCT_USE_RN_DEP=0`、`RCT_USE_PREBUILT_RNCORE=0` 改为源码构建；Hermes 需先把 `hermes-ios-<version>-release.tar.gz` 下载到 `ios/Pods/hermes-engine-artifacts/`，并用 `HERMES_ENGINE_TARBALL_PATH` 指向它。


签名约束：本机 Apple 账号是**免费个人团队** `Z2T699MM6K`（xiao xiongx），只能出开发签名 IPA（7 天过期、需登记设备 UDID），**不能**做 App Store / TestFlight / Ad Hoc 分发。如需正式分发，必须提供付费 Developer 账号的 Team ID 与分发材料。

已登记真机：熊枭的 iPad，UDID `9b1d0ccbaa83186e870714982b75822a21035075`（iOS 16.7.16）。安装命令：

```bash
xcrun devicectl device install app --device 9b1d0ccbaa83186e870714982b75822a21035075 build/ios/export/xiaoxiongApp-<版本>[-<环境>].ipa
```

## 其它命令

```bash
npm run type-check   # tsc --noEmit
npm run lint
npm test
npm start
```

## 注意事项

- **最低版本**：iOS 最低 16.4（KWS 库 `@siteed/sherpa-onnx.rn` 的 podspec 硬约束，预编译静态库；配置在 `ios/Podfile` + `project.pbxproj` 的 `IPHONEOS_DEPLOYMENT_TARGET`），低于此版本如 iOS 15.1 的 iPhone 8 装不上；Android 最低 API 24（`android/build.gradle` 的 `minSdkVersion`，targetSdk 36 / compileSdk 37）。改部署目标前先确认 sherpa-onnx 是否支持。
- Android `namespace` 保持 `com.xiaoxiongapp`（与 Kotlin 包名一致），只有 `applicationId` 随 `appId` 变化；不要改 namespace，否则 R 类会找不到。
- `app.json` 由同步脚本生成，`index.js` 从它读取 moduleName；无需手动改。
- 不使用 xcconfig 注入签名配置：`baseConfigurationReference` 会被 `pod install` 覆写，签名设置直接写在 `project.pbxproj` 的 build settings 里。
- `build/`、`Pods/`、`node_modules/` 已被 gitignore，打包产物不入库。
- 数据小圆球 90s 倒计时（`App.tsx`）：用绝对到期时间 `peekDeadline` + 数据引用版本 `peekSource`，**归零 tick 绝不 setDataPeekRemaining(0)**（会晚到覆盖新数据的 90 重置，导致新圆球不倒计时）；归零只按引用清「当前这份」数据，新数据（同类/异类）到达无条件重置到期时间。开关详情页沿用原到期时间，不重置。

## 真机闪退问题（未解决，待官方库）

现状：IPA 可打包可安装，但启动即闪退。崩溃堆栈为
`com.meta.react.turbomodulemanager.queue` 上 `std::terminate`（C++ 异常），
与 JS 代码无关——已验证禁用 nodejs runtime 和 sherpa KWS 后仍崩。

根因：`@siteed/sherpa-onnx.rn` 的 TurboModule 在原生层自动注册。其官方预编译库
`sherpa-onnx-binaries-2.0.2.zip`（85MB，含 libonnxruntime.a）需从 GitHub 下载，
但当前网络不通。用 app-product 的框架替代会导致 C++ 符号不匹配 → 初始化崩溃。

解决方向（二选一）：
1. 获取官方库 `https://github.com/deeeed/audiolab/releases/download/sherpa-onnx-prebuilt-v2.0.2/sherpa-onnx-binaries-2.0.2.zip`，
   解压到 `node_modules/@siteed/sherpa-onnx.rn/install/prebuilt/ios/`，恢复原始 podspec
   （`build/ios/config-backups/sherpa-onnx-rn.podspec.orig`），重新 pod install。
2. 改用 VoiceActivator 的英文 KWS（不支持中文唤醒词）。

相关备份在 `build/ios/config-backups/`：
`sherpa-onnx-rn.podspec.orig`、`VoiceActivator.podspec.orig`、
`new_architecture.rb.orig`、`react_native_pods.rb.orig`、`Podfile.orig`。
当前 node_modules 被打了本地补丁（关闭新架构、sherpa podspec 适配），重装依赖会丢失。

## 打包依赖本地备份（无需重复下载）

以下依赖从 GitHub 下载困难，已在项目内 `build-deps/` 存一份（已 gitignore，不入库，本地保留）：

- `build-deps/sherpa/sherpa-onnx-binaries-2.0.2.zip`（82MB，官方 sherpa-onnx 库，sha256 `9f265db2...82bff`）
- `build-deps/hermes/hermes-ios-260318099.0.5-{release,debug}.tar.gz`（Hermes 引擎）

重装 `node_modules` 或清理 `Pods` 后，执行一键恢复：

```bash
npm run deps:restore     # 恢复 sherpa 库 + Hermes tarball → pod install → config:sync
```

恢复后正常打包：
```bash
npm run build:ios:ipa    # 完整构建（原生改动后需要）
npm run build -- ios fast  # 快速构建（仅 JS/资源改动，秒级；产出 Hermes 字节码）
npm run build:js:fast      # 等价快构入口（兼容旧用法）
```

## 语音会话状态机（2026-12-02 收敛）

### 主 phase（单一事实源，session 权威）
`VoiceSession` 的 `phase` 是唯一阶段来源；App 只镜像，不再用 events 重算第二套状态。
7 个阶段：`preparing | failed | idle | wake | listening | thinking | answering | done`
- `speaking` 已合并进 `answering`；播报进度由 `ttsStatus`（preparing/speaking/done/failed）子状态表达
- `done` 是回答终态（短暂但可观察，约 400ms）：LLM 首次吐字→`answering`，播报结束（成功/失败）或思考失败（LLM 调用失败）→`done`→出栈或回 `listening`
- 识别失败（ASR）不算回答流程：提示后继续听（回 `listening`），不进 `done`
- 事件映射（`App.tsx phaseFromEvent`）：`llmStart → thinking`，`llmDelta/ttsStart → answering`，`answerDone → done`，`ttsEnd/bargeIn/ready → idle`；`asrFinal/queued` **不驱动 phase**（queued 事件只更新排队数，识别后的 phase 由 `processText` 的 `setPhase('thinking')` 驱动）

### 子状态
- `listening` 子状态三级递进（`asrState` 显式枚举，调试面板显示）：
  - `collecting` 采集中：麦克风开着但用户未说话（`!speechActive && !recognizing`）
  - `recognizing` ASR识别中：VAD 检测到语音（`speechStart`）或 ASR 在途
  - `success` / `failed` ASR识别成功/失败：成功→入队；失败→回采集中继续听
  - 另有 `idleStage`（还在吗/退下两段静音计时，由 `IdleExitMonitor` 管理）
- `thinking`：无额外子状态
- `answering`：`ttsStatus`（播报进度）、`ducking`（播报门控）、`bargeIn`（插话，排队处理）

### 插话与排队
- **AEC 与插话的互相影响**（两个开关，默认都开）：
  - AEC 关 → 播报声会混进麦克风，播报期间**不喂 VAD**（否则播报声被当成插话），只能靠 KWS 唤醒词打断
  - AEC 开 → 系统消除回声，播报期间可检测插话；但仍需「允许插话」开关也开
  - 「允许插话」关 → 思考/播报期间都不检测插话
  - 一句话：**思考期插话只需「允许插话」；播报期插话要「允许插话」+ AEC 都开**
- 插话识别成功 → 入队不打断当前流程，主 phase 保持 thinking/answering，「我说」框右上角显示排队数
- 队列 `pendingUtterances`（长度设置 3/5/8/10，默认 5，超了丢最早）；`queued` 事件只更新排队数，不驱动 phase
- **出栈时机**：当前流程正常完成（`notifySpeechDone`）或异常完成（`endRoundOnError`）后，`drainIfIdle(force)` 取队首 → `asrFinal` 刷新「我说」→ `processText()` 直接升级为 thinking→answering 正流程（无 queued 主 phase）
- `processText(text)` 是出队后的正流程（LLM→TTS），新流程与插话出栈共用

### 空闲退下（IdleExitMonitor）
`src/core/session/idleExit.ts` 独立状态机，只监听「还在吗/退下」两段静音：
- stage0→静音1(promptMs)→播「还在吗」→stage2→静音2(exitMs)→播「再见」退下
- 任意状态变化（说话/识别/回答/播报门控）都由 `sync()` 统一 arm/cancel，两段一起清零重来
- 调试面板显示 `idle:stageN 还在吗Xs 退下Ys can:Y/N`

### 服务端契约（重要）
ASR/LLM/TTS **一律不传 model/provider/voice**，全部沿用服务端 DashScope 全局配置；硬编码模型名（sensevoice-small / deepseek-flash）或 Edge 音色（zh-CN-XiaoxiaoNeural）会报 `model_not_found` 或播报失败。WS 优先、HTTP 兜底。

### 多入口（流程起点不唯一）
状态机不是单线从 preparing 一路走到底，不同流程从不同阶段进入：
- 启动/准备流程：从 `preparing` 开始（App 启动加载 KWS）
- 唤醒流程：从 `wake` 开始（KWS 命中「你好小熊」）
- 按键说话：从 `listening` 开始（点头像 pushToTalk，跳过 wake）
- 插话流程：从并行的 `listening` 开始（thinking/answering 期间 VAD 检测，入队）
- 识别后处理：从 `listening` 识别成功后入队（`enqueueUtterance()`，`drainIfIdle()` 见主流程空闲即出栈）

所有入口最终汇入 `thinking → answering → done` 的正流程；`done` 后检查队列，有则出栈、无则回 `listening`。

### 完整流程图（含所有分支）

```mermaid
stateDiagram-v2
    [*] --> preparing: App 启动

    preparing --> idle: KWS 加载成功 / ready
    preparing --> failed: KWS 加载失败
    failed --> preparing: 重试

    idle --> wake: KWS 命中「你好小熊」
    idle --> listening: 点头像(pushToTalk)
    wake --> listening: 唤醒成功

    state listening {
        [*] --> 空闲
        空闲 --> 识别中: speechStart(VAD)
        识别中 --> 空闲: 识别失败→继续听(asrFinal 空/错误)
        识别中 --> 入队: 识别成功(enqueueUtterance)
        空闲 --> 还在吗: 静音1(promptMs 到)
        还在吗 --> 退下: 静音2(exitMs 到)
        退下 --> [*]
    }

    listening --> thinking: 识别成功 + 主流程空闲→drainIfIdle 立即出栈→processText(setPhase thinking)
    listening --> listening: 识别成功 + 主流程忙(thinking/answering)→留 session 队列、phase 不变、UI 显示排队数

    state thinking {
        [*] --> LLM生成
        LLM生成 --> 吐字: onToken 首字
    }

    thinking --> answering: 首次吐字
    thinking --> done: LLM 调用失败(endRoundOnError)

    state answering {
        [*] --> 播报准备: ttsStatus=preparing
        播报准备 --> 播报中: ttsStatus=speaking
        播报中 --> 播报完成: 正常播完(ttsEnd)
        播报中 --> 播报失败: TTS 失败(error:tts)
        播报中 --> 插话检测: 插话开关开+VAD 检测(handleBargeIn)
        插话检测 --> 播报中: 识别成功→入 session 队列(主 phase 仍 answering，不打断)
    }

    answering --> done: 播报结束(成功或失败,completeAnswer)

    state done {
        [*] --> 完成态: answerDone 事件(约 400ms 可观察)
    }

    done --> thinking: 队列有→drainIfIdle(force)出队首→(瞬时 queued)→processText
    done --> listening: 队列无→回听态

    listening --> idle: 点头像/静音退下
    answering --> idle: 点头像/KWS 打断(interrupt)
    done --> idle: interrupt

    note right of done
        done 是回答终态
        成功/失败都经过
        识别失败不进 done(继续听)
    end note

    note left of thinking
        主流程忙 = phase 在 thinking/answering
        或 answeringActive=true
        忙时识别结果留 session 队列、主 phase 不变（UI 显示排队数）
        闲时/done 后 drainIfIdle 出队首→瞬时 queued→processText
        queued 只是出栈瞬间的过渡，不是停留阶段
    end note
```

**分支要点**：
- 识别失败（ASR）：listening 内 识别中→空闲，继续听，不进队列、不进 done
- 识别成功：入 session 队列后由 drainIfIdle 判断——主流程空闲（不在 thinking/answering 且 answeringActive=false）→立即出栈（瞬时经过 queued，只为刷新「我说」文本）→thinking；主流程忙→留队列、主 phase 不变，UI 靠排队数体现
- 思考失败（LLM）：thinking→done→（队列有则出栈 / 无则回 listening）
- 播报失败（TTS）：answering 内 播报中→播报失败→done
- 插话：answering 期间检测到→入 session 队列（主 phase 仍是 answering，不是 answering 子状态）；当前流程 done 后 `drainIfIdle(force)` 出队首→`processText` 升级为正流程（无 queued 主 phase）
- 任何阶段点头像/KWS 唤醒都可 interrupt→idle

### 子状态机 1：ASR（语音识别）

```mermaid
stateDiagram-v2
    [*] --> 未连接: 会话初始化

    state "WS 连接管理" as WS {
        未连接 --> 连接中: ensureStreamingAsr()
        连接中 --> 已连接: open + task-started
        连接中 --> 未连接: onError → 播「没听清」+ 后台重连
        已连接 --> 未连接: finish()/close()/打断
        未连接 --> 连接中: 定时重连(scheduleAsrReconnect，网络恢复后连上)
    }

    已连接 --> 喂音频: listening 阶段逐帧 feed(pcm)
    喂音频 --> 识别中: VAD speechStart
    识别中 --> 出部分结果: WS onPartial(isFinal=false) → asrPartial 草稿
    出部分结果 --> 识别中: 继续说话

    识别中 --> 定稿: speechEnd → finish()
    定稿 --> 成功: WS 返回文本 或 HTTP 兜底(transcribe)
    定稿 --> 失败: WS 无结果 + HTTP 超时/错误

    成功 --> 入队: enqueueUtterance(text)
    失败 --> 继续听: 播「没听清」→ listening(不进队列、不进 done)

    note right of 已连接
        WS 优先、HTTP 兜底
        不传 model/provider
        沿用服务端 DashScope
    end note
```

### 子状态机 2：LLM（大模型生成）

```mermaid
stateDiagram-v2
    [*] --> 待生成: 识别成功出栈 → thinking

    待生成 --> 生成中: 发起 LLM 请求(aiHandler / llm.generate)
    生成中 --> 吐字: 首个 onToken → setPhase(answering) + emit llmDelta

    state "生成中" as 生成中 {
        吐字 --> 持续吐字: 后续 token → llmDelta(按句 speak)
        持续吐字 --> 吐字: 继续
    }

    生成中 --> 生成完成: LLM 正常返回 → llmDone(reply)
    生成中 --> 生成失败: 超时(12s)/异常/返回空 → error:llm

    生成完成 --> 播报: reply 交给 speak() → answering 播报子流程
    生成失败 --> 完成终态: 播安抚语 + endRoundOnError → done

    吐字 --> 完成终态: 用户打断/新轮次作废(gen 变化)

    note right of 生成中
        流式 SSE，首 token 即切 answering
        生成完成不一定播报完成
        replyDone 由 ttsStart 才置位
    end note
```

### 子状态机 3：TTS（语音合成播报）

```mermaid
stateDiagram-v2
    [*] --> 待合成: speak(text) 入队

    state "并行合成（每段立即启动）" as 合成 {
        待合成 --> WS合成中: synthesizeStreamingTts(text)
        WS合成中 --> HTTP兜底: WS 失败(error/超时)
        HTTP兜底 --> 合成成功: HTTP 200 返回 WAV
        WS合成中 --> 合成成功: task-finished 收齐音频帧 → 写临时 WAV
        WS合成中 --> 合成失败: task-failed / 无音频数据
        HTTP兜底 --> 合成失败: HTTP 非 200 / 网络错误
    }

    合成成功 --> 播放排队: playTask 链入 queue(按入队顺序)
    播放排队 --> 播放中: 前一段播完 + 本段合成就绪 → notifyTtsStart
    播放中 --> 段完成: onAudio(uri) 播完 → ttsSegmentDone + 喂 watchdog

    段完成 --> 播放排队: 还有后续段
    段完成 --> 全部完成: pendingSegments=0 → notifyTtsDone → ttsEnd

    播放中 --> 播报失败: TTS error → 系统TTS兜底 / MP3兜底 / error:tts
    合成失败 --> 播报失败

    播放中 --> 超时: watchdog 30s 未播完 → notifySpeechDone(false)
    播报失败 --> 完成终态: done
    超时 --> 完成终态
    全部完成 --> 完成终态: done

    播放中 --> 被打断: stop()/interrupt() → epoch++ 作废所有段

    note right of 播放排队
        合成并行、播放串行
        绝不同时出声
        WS 优先、HTTP 兜底
        不传 model/provider/voice
    end note
```

### 插话归属规则（全局唯一「正在听」）
- **同一时间「正在听」永远只有一个**：由 `speechActive`（VAD 语音区间）+ `emit('speechStart')` 表达，不是一个独立主 phase
- 主 phase 是单值，表达**主流程**：`preparing/idle/wake/listening/thinking/answering/done`
- 当「正在听」发生时，主流程状态决定它归属：
  - 主流程空闲（phase=listening）→ 属于**主流程**的听 → 识别成功出栈成新主流程 thinking
  - 主流程忙（phase=thinking/answering）→ 属于**插话流程**的听 → 识别成功进「排队中」（session 队列）
- 插话流程只有两个阶段：**正在听**（speechActive）→ **排队中**（pendingUtterances 队列 + `queued` 事件更新排队数）
- 插话出栈（`drainIfIdle`）→ 升级为新的主流程（phase→thinking→answering→done）
- 因此 `queued` 不是主 phase 的停留值，而是插话流程的阶段；主流程忙时 phase 保持 thinking/answering 不变

### 插话实时显示
- 插话识别走 `StreamingAsr.transcribeSegment(pcm, onPartial)`，`onPartial` 在识别过程中实时回传滚动文本
- session 收到 partial 立即 `emit('bargeInText', partial)` → App 设 `bargeInDraft` 显示「插话：xxx」，不必等入队完成
- 识别完成入队时再发一次最终文本的 `bargeInText`（覆盖 partial），随后进「排队中」
- 回声 partial 用 `isPlaybackEcho` 过滤，避免播报声被当成插话显示

### 插话识别失败
- 插话识别（handleBargeIn）失败时**静默忽略**，不 emit error、不弹提示：插话只是补充，不该打扰主流程
- 但插话识别过程中已显示的 partial 文字（`bargeInDraft`）仍按 2.5s 超时自动清除

### 识别统一（正常识别 = 插话识别）
- **只有一个识别入口** `handleUtterance(audio, isBargeIn)`；`handleBargeIn` 已删除
- 触发识别那一刻看主流程状态决定 isBargeIn（`isBargeInAtTrigger`）：已在识别中（recognizing=true）→ 自己是主流程；phase=thinking/answering 且不在识别中 → 插话
- 两套识别失败行为不同：正常识别提示「没听清」并继续听；插话失败静默（空 `asrFinal` 只用于清 recognizing/光球，不入队）
- 识别成功后都 `enqueueUtterance(text, isBargeIn)`：入队即发 `asrFinal`（显示文字到「我说」框 + 清 recognizing），partial 实时显示（插话走 `bargeInText`，正常走 `asrPartial`）
- **光球识别效果不再要求 phase=listening**：`VoiceOrb` 的 recognizing 优先于 answering，插话识别时光球也显示识别动画
- 状态不乱变：`asrFinal`/`queued` 事件不驱动主 phase，主 phase 只由 session `setPhase` 经 llmStart/llmDelta/ttsStart/answerDone/ttsEnd 同步

### 插话队列长度设置
- 「允许插话」开关下可配队列长度：3/5/8/10（`bargeInConfig.ts` 的 `BARGE_IN_QUEUE_OPTIONS`），默认 5，持久化
- session 的 `enqueueUtterance` 用 `getBargeInQueueLength()` 替换原硬编码 MAX_PENDING，超出丢最早的

### AEC 与插话的门槛关系
- 默认值：AEC 关闭、插话开启（互不影响的两个开关）
- AEC 现在真正影响插话检测门槛（feedAudio 的 `canDetectSpeech`）：
  - `listening`：始终喂 VAD
  - `thinking`（无播报声）：只需插话开关开
  - `answering`（有播报声）：需插话开关 **且 AEC 开** 才喂 VAD——否则播报声会被误判成插话，此时只能靠 KWS 唤醒词打断

### 默认值（2026-12-02）
- `app.config.json`：`aec.enabled=true`、`bargeIn.enabled=true`、`bargeIn.queueLength=5`
- 两个开关独立，但默认值匹配：都开时播报期间可插话（AEC 消除回声 + 插话开关放行）
- 用户手动改过的值存 AsyncStorage 优先于配置文件默认

### 自动退下开关
- 唤醒设置里「自动退下」开关，默认开；关闭用于调试（唤醒后保持听态，不播「还在吗/再见」）
- `autoExitConfig.ts` 持久化；session 的 `idleExitCheck()` 关闭时直接 `idleMonitor.cancel()`，不安排任何退下计时
- 关闭时 `wakePromptMs/wakeExitMs` 选项在设置页隐藏

### TTS WS 合成：服务端不发 task-finished（重要）
- 实测服务端 TTS WS 任务在发完音频帧后**不回 task-finished**（对照实验：不发 finish-task 甚至只回 4 字节空帧）
- 音频帧实测：finish-task 后约 3.5s 开始密集到达，8.77s 收齐约 17 帧/完整音频，间隔 ≤0.8s；之后 19s/39s 的零星帧是残留
- 处理：`streamingTts` 用**帧空闲计时**（2.5s 无新帧即 finishWithAudio）兜底，不再死等 task-finished；总超时 30s 时若已有帧也当完成
- 之前「没声音 + 正在播报却显示正在听」的根因就是死等 task-finished → 30s 超时 reject → 音频被丢弃 + phase 回 listening 但 ttsStatus 留 speaking

### TTS WS 的 WAV 头必须重写（"没声音"根因）
- 服务端首帧带的 WAV 头只按第一片段大小写（实测 data size=8000，而实际 PCM 有 11 万字节），直接拼接所有帧 → 播放器按头只读 0.17 秒 → **几乎无声**
- 修复：`streamingTts.finishWithAudio()` 拼接后**按实际 PCM 长度重写 44 字节 WAV 头**（RIFF size=36+pcmLen、data size=pcmLen，采样率/声道/位深从首帧头读取），再写文件
- 验证：坏 WAV duration 0.17s → 重写后 2.32s（ffprobe 确认）

### 播报状态：成功 vs 失败
- 合成/播放真正失败才显示「播报失败」；WAV 头坏导致的"无声"不算播放失败，而是合成数据问题，修头后正常播报

### 识别卡死在 recognizing 的修复
- 根因：ASR 返回空文本（WS 连不上/没听清）或判为播报回声时，原代码直接 return 或 setPhase('idle')，**没清 asrState/recognizing、没发 asrFinal**，导致 UI 卡在「识别中…」、调试 asr:recognizing 不变、ASR 连接不重建
- 修复：空文本/回声两条路径都 `asrState='failed'; recognizing=false; emit('asrFinal','')` 清 UI 识别态，`setPhase('listening')` + `ensureStreamingAsr()` 回听态重建连接，不进 idle

### 排队文字不显示 + 思考停顿合并（2026-12-03）
- 排队中的识别文字**不显示到「我说」框**：`enqueueUtterance` 入队只发空 `asrFinal`（清识别态），`drainIfIdle` 出栈时才发带文本的 `asrFinal` 显示
- VAD 端点静音默认 1200ms（选项 400/800/1200/2000，去掉无用的 200），容忍说话中间的思考停顿
- VAD 加 800ms 合并窗口：segment 提交后先暂存 pendingSegment，期间又检测到说话（思考后继续说）则把两段音频合并成一段识别，避免「科比」「能力」被切成两句
- VAD 强制超时提交：持续说话（无静音）时按 maxSpeechMs 提交，避免 buffer 累积到 24 分钟被服务端以 >120s 拒绝

### 播报期间 KWS 唤醒词打断（2026-12-03）
- 根因：`sootheSounds.ts` 的 `Sound.setCategory('Playback')` 让 TTS 播放时音频会话是 Playback（不录音、不做 AEC），播报声淹没唤醒词，`kws` 实测 22801 次检测只成功 1 次
- 修复：改为 `Sound.setCategory('PlayAndRecord', false)`——播报时麦克风保持开启，系统 AEC 消除播报声，KWS 能检测到「你好小熊」
- 风险：PlayAndRecord 默认走听筒，播报音量可能偏小（react-native-sound 的 setCategory 不支持 defaultToSpeaker 参数）；若音量太小需换播放器或改原生
- KWS 命中回调在播报/思考期会 `tts.stop()` + `interrupt()` + `beginListening()`，逻辑已具备

### 本地干扰过滤（不追求 100%，挡大多数）
目标：别被设备播放声/外界噪音轻易触发识别。喂给 ASR 前两道本地门控：
1. `isAudioPlaying()`（sootheSounds 的 currentSound 非空）→ 设备正在播 TTS/提示音，麦克风多是播放声，**不喂 ASR**（KWS 始终喂，唤醒词仍可打断）
2. VAD 判定：只有 `this.voiced`（已确认说话）或连续 ≥2 帧超阈值（刚开口）才喂 ASR；静音/单帧噪音/环境噪音不喂
- 插话仍可：播报期间插话走 VAD + handleBargeIn 独立识别，不受第 1 条影响（第 1 条只挡流式 ASR 喂入）
- 打断后 echo guard：interrupt 和「我在」播完都保持 1.5s ducking，避免播报尾音被识别成乱码

### ASR 本地门控：开头不丢
- VAD 喂 ASR 的判定放宽回 `this.voiced || isVoiced`（单帧超阈值就喂），保证说话开头「你好」不丢字
- 干扰过滤不靠卡帧数（会丢字），而靠：device-playing 门控 + echo guard + VAD 自身 3 帧确认 voiced（单帧噪音不会累积成有效语音）

### 排队卡死修复（2026-12-03）
- 根因：`drainIfIdle` 出栈时设 `answeringActive=true`，但 processText 走了 ASR 接收超时（onError）等异常路径没调 completeAnswer，`answeringActive` 残留 true → `isMainFlowRunning()` 恒 true → 队列永久不出栈（截图 flow:listening/ans:Y/run:Y q:2）
- 修复三处：① onError 时若 phase 已回 listening/idle 且 answeringActive=true，强制清标记 + completeAnswer；② drainIfIdle 设 answeringActive 时启动 40s answerGuardTimer 兜底，超时强制清+出栈；③ interrupt/ completeAnswer 里清 timer 并清 answeringActive
- 「我说」框右上角「排队 N」可点击展开，显示排队内容列表（pendingList）；展开态 queueExpanded 在 App 层维护

### VAD 轻声识别阈值（2026-12-03）
- 现象：声音小就识别不到。调试 `nf:8 thr:230` —— 环境底噪很低时起始阈值被固定下限 `margin+80`(=230 for medium)卡住，轻声 rms 100-200 达不到
- 修复：下限从 `margin+80` 降到 `margin+30`（medium 180 / high 110），结束阈值下限 `margin*0.5+40`→`+20`；仍保留 `noiseFloor*2+margin` 自适应，抗干扰不退化

### VAD 灵敏度平衡（轻声 vs 外界人声）
- 矛盾：纯能量阈值无法区分「近处轻声」和「远处外人说话」；降阈值轻声进来但外界人声也进来，升阈值则轻声没
- 现参数：起始阈值 `max(noiseFloor*2.8 + margin, margin+50)`，medium=200 / high=130；底噪倍数 2→2.8 让「明显高于底噪」才算语音，挡住远处人声
- 调试看 `thr:` 实时值 + `nf:` 底噪 + `seg:` 提交音频长度；若外界仍进来可再调倍数，若轻声没可降下限

### VAD 阈值参数可配置（2026-12-03）
- `VadConfig` 新增 `noiseFactor`（底噪倍数，选项 2/2.4/2.8/3.2，默认 2.8）、`thresholdFloor`（下限 margin 加数，选项 30/50/80，默认 50）
- 公式：`startThreshold = max(noiseFloor * noiseFactor + margin, margin + floor) * bargeFactor`
- 设置页 VAD 组可调；持久化 + 响应式。默认值来自 app.config.json 的 vad.noiseFactor / vad.thresholdFloor
- 调整指引：外界人声误触发→调高 noiseFactor；轻声识别不到→调低 thresholdFloor

### 丢开头字修复（2026-12-03）
- 现象：「今天天气怎么样」识别成「天天气怎么样」，丢「今」
- 根因：VAD 在确认语音前（voiceFrames < 3）的超阈值帧不进 buffer，确认时才开始 push；HTTP 兜底用 VAD segment → 开头 3 帧丢失
- 修复：所有超阈值帧都进 buffer（含确认前），确认时不清空；未确认时的静音才清 buffer（防噪音污染）
- 草稿区显示：去掉 llmStart 时清 asrDraft 的逻辑，让识别文字在出栈后停留 2.5s（asrFinal 的 timer 自然清除）

### ASR/TTS 统一兜底规则（2026-12-03）
- **统一规则**：WS 连上后「识别失败 / 合成失败」才走 HTTP 兜底；WS 没连上不算失败，不兜底（避免连接问题被 HTTP 识别成乱码）
- ASR：`vad.onSpeechEnd` 触发识别前检查 `streamingAsr.isReady()`，WS 没连上直接丢弃这段（UI 显示「识别连接中·采集中」）；连上后 finish 空结果才 HTTP 兜底
- TTS：`synthesize()` 走 WS，WS 连上后合成失败 catch → HTTP 兜底
- 调试日志（debug 模式）显示连接状态：`conn:asr:ON/OFF/tts:PLAY/IDLE`
- 新增 `StreamingAsr.isReady()` / `VoiceSession.getAsrReady()` / `App` 的 asrReady state，供 UI 区分「识别连接中」与「采集中」

### 播报期间 KWS 打断
- 实测 `Sound.setCategory('PlayAndRecord')` 会让麦克风采集路径异常、KWS 唤醒检测失效（30s 只喂 10 帧），**已撤回改回 `Playback`**
- 播报期间打断困难是播报声干扰 KWS 的物理限制，靠 echo guard + 插话通道处理，不牺牲正常唤醒
- 调试抓 KWS 日志：`idevicesyslog -u <udid>` 过滤 `SherpaOnnxKWS` 的 acceptWaveform/Decoded/keyword

### 服务不可用处理（2026-12-03）
- WS+HTTP 同域：WS 重试耗尽视为服务不可用（HTTP 也连不上），不再走 HTTP 兜底、不弹「听不到」
- `asrServiceDown` 标志：连接失败时置 true 并停止采集（feedAudio 不喂 VAD/ASR），后台每 3s 静默重连；连上后自动恢复采集
- UI：状态标签上方显示红色「服务不可用，听不到你说话」；调试行 `conn:asr:OFF(DOWN)` 显示状态
- 去掉「识别连接中」草稿提示：WS 没连上时草稿区留空，连上后才显示「采集中…」

### 服务不可用误判修复（2026-12-03）
- 现象：后端正常、调试 `conn:asr:ON`，UI 却显示「服务不可用，听不到你说话」
- 根因：已完成的旧 ASR 连接触发 onError，无条件设 `asrServiceDown=true`，把已恢复的服务误标成 DOWN
- 修复：onError 只认「当前连接且未 ready」的错误（`this.streamingAsr === sasr && !sasr.isReady()`）才标记 DOWN；新连接 ready 时清 DOWN
- 「采集中…」与错误提示两行合并：状态上方只有一个文字区，服务不可用时覆盖该区（红色错误文案），不再另起一行

### 播报期「你好小熊」打断：ASR 文本兜底（2026-12-03）
- 背景：播报声干扰本地 KWS，播报期间喊「你好小熊」检测不到（实测 KWS 只回空 keyword）；用户选择 ASR 文本兜底方案
- 实现：`handleUtterance` 识别成功后，若 `currentIsBargeIn`（播报/思考期插话）且文本含唤醒词（`isWakeWordInText`：你好小熊/小熊/你好…熊），则 `tts.stop()` + `interrupt()` + `beginListening()` 直接打断，不入队；KWS 仍优先（非播报期走 KWS）
- 注意：`isWakeWordInText` 里变量不能叫 `t`（会遮蔽 i18n 的 `t()`）——之前因此编译失败过

### 播报期插话检测被 ducking 掐断（关键修复 2026-12-03）
- 现象：「你好小熊」打断不了，插话更困难
- 根因：TTS 出声回调 `setTtsPlaybackCallbacks` 里 `setDucking(true)`，播报全程 ducking=true，`feedAudio` 的 `if (this.ducking) return` 让 VAD 完全收不到音频 → 插话检测不到 → 刚加的 ASR 唤醒词兜底也没机会执行
- 修复：TTS 出声时不再 setDucking，改用 `vad.setBargeInMode(true)` 高阈值过滤播报声（VAD 仍工作）；ducking 只留给「我在/还在吗」短提示音；播报结束 notifySpeechDone 里 setBargeInMode(false)
- 配合 ASR 文本兜底：播报期插话识别文本含唤醒词 → tts.stop + interrupt + beginListening 直接打断

### 唤醒后立刻说话被吞（2026-12-03）
- 现象：首次唤醒立刻说话采不到；改 high-threshold 后「我在」自己又被识别
- 根因：beginListening 播「我在」用 `setDucking(true,3000)` + finally 再续 1.5s = 4.5s 完全掐断 VAD，用户紧跟的话被吞
- 修复：`setDucking(true, 1500)` 仅覆盖「我在」播放（~1s），播完 `.finally(setDucking(false))` 立即解除、不续静默窗；1.5s 只是回调丢失的超时保险
- 播报期 TTS 出声则用 bargeInMode 高阈值（不掐断 VAD），与「我在」短提示音区分处理

### 唤醒词 ASR 兜底失效的真正原因（2026-12-03）
- 现象：播报期喊「你好小熊」说好几遍都打断不了；诊断框 `插话 n0/- ""`
- 根因：`handleUtterance` 里先用正则把唤醒词「你好小熊/小熊/你好」从识别文本 replace 掉，之后才 `isWakeWordInText(text)` 判断——文本里唤醒词已被删，永远判不出来。ASR 兜底形同虚设
- 修复：把唤醒词判断移到 replace **之前**，用原始识别文本判断；命中则 tts.stop + interrupt + beginListening 打断，被打断的文本记入 bargeInDebug.wake=true（诊断框显示「✓唤醒词」）
- 教训：文本预处理（去唤醒词）和基于原文的判断要注意顺序

### 播报期 KWS 打断：重新定位（2026-12-03）
- 用户明确：「你好小熊」打断和插话是两码事，必须走 KWS，不能塞进插话识别链路
- 之前误把唤醒词判断放在插话识别结果里（且文本常为空），方向错；已撤回插话独立识别改动
- 真正根因（新判断）：`Sound.setCategory('Playback')` 让 iOS 音频会话是 Playback category → **麦克风输入被系统关闭**，播报期 KWS 根本收不到音频（日志实测播报期 acceptWaveform 只有 4 帧）
- 修复尝试：`Sound.setCategory('PlayAndRecord', true)`——全程开麦克风，mixWithOthers=true 避免之前 false 导致的采集异常。iPad 无听筒，播报仍走扬声器，音量不受影响
- 待真机验证：播报期喊「你好小熊」能否触发 KWS 检测 + 打断

### 光球识别中图标 + 识别时降音量（2026-12-03）
- 光球三态区分：采集中 = 声波条（最形象，正在听你说话）；ASR识别中 = ⊚ 图标；回答/播报 = ◉ 图标；思考 = 三个点流动
  - App 新增 `asrSubState`（getAsrState）传给 VoiceOrb，区分 collecting/recognizing
- 识别时降播报音量：新增 `duckWhileListeningConfig.ts`（开关 + 音量档位 0.3/0.4/0.5/0.6，默认开/0.5），播报期 VAD 检测到说话 → 压低 TTS 音量让本地 KWS 更容易听到「你好小熊」，说完恢复 1.0
- 用户的核心质疑：「既然能知道有人说话，为啥打断不了？」—— VAD 的能量阈值只判断"有声音"（播报声自己也会触发），KWS 才识别"是不是你好小熊"，两者是不同能力；降音量是缓解播报声干扰 KWS 的手段

### 光球波形：一进一出（2026-12-03）
- 采集中（声音**进**）：横向波浪——9 个圆点沿水平方向上下错相起伏，波横向传播
- 回答/播报（声音**出**）：竖条频谱——6 根竖条上下跳动向外发散
- ASR识别中：12 段圆点组成的进度环，逐段点亮，完成=整圆
- 思考：三个点依次明暗流动
- 方向语义：进(横波) vs 出(竖条)，一眼可分

### 识别状态图标同步（2026-12-03）
- 问题：文字都出来了，识别中图标才显示——App 用 500ms 定时器轮询 asrState，时序滞后
- 修复：新增 `asrStateChange` 事件（text 携带状态值），session 的 `setAsrState()` 统一切换并立即 emit；App 收到事件即时 setAsrSubState，图标和文字同步
- 进度环点亮间隔 220ms → 90ms，12 段约 1s 走完

### 唤醒后显示采集中 + 播报图标颜色（2026-12-03）
- 唤醒后（说「你好小熊」→ 播「我在」）光球应显示**采集中**声波，不能残留上一轮的「识别中/成功/失败」
- 修复：`beginListening()` 里 `emit('listening')` 后 `setAsrState('collecting')`；App 事件处理把 `listening` 也加入清 `recognizing` 的事件集合
- 播报图标红色的原因：`theme.ts` 的 `speaking` token 之前是 `accent2`，暖橙主题 `accent2=#ff6b6b`。改为 `speaking: c.accent`，播报边框/竖条图标统一跟主题主色

### 首次唤醒要喊两遍（2026-12-03）
- 根因：App 启动时 `startMic` 与 `session.start()`（KWS 模型加载）并行，加载期间 `feedAudio` 里 `if (!kwsReady)` 直接丢弃音频，用户第一遍「你好小熊」正好落在加载期被丢
- 修复：① `SherpaKws.feedAudio` 改为入队 + `pump()` 串行消费 `acceptWaveform`（保证严格按音频顺序，避免并发 Promise 乱序丢检测）；② `VoiceSession` 在 `kwsReady=false` 期间缓存最近 30 帧（~3s）音频，`kws.start()` 完成、回调注册后回放给 KWS，第一遍也能被检测到
- 另外：`stop()` 清空 KWS 队列

### 光球图标颜色统一（2026-12-03）
- 问题：采集/思考/识别图标用 `c.text`（白），播报图标用 `c.speaking`（主题色），四个活动态颜色不一致
- 修复：四个活动态图标统一 `c.accent`（采集/思考/识别/播报），idle 的 ◎ 保持 `c.text` 弱化

### 识别中图标与文字严格同帧（2026-12-03）
- 问题：草稿区文字随 partial 快速滚动，光球却要晚一拍才切「识别中」进度环
- 根因：图标依赖 `recognizing` + `asrSubState` 两个独立 state，与文字（`asrDraft`）不是同一数据源，事件到达/轮询（500ms 的 `setAsrSubState`）会错开
- 修复：App 新增 `partialActive`，`asrPartial` 事件里与 `setAsrDraft` 同一次 setState 置 true；`asrFinal/error/bargeIn/ttsEnd/answerDone/listening` 置 false。VoiceOrb 新增 `drafting` prop，`drafting || (recognizing && asrSubState==='recognizing')` → 识别中
- 结果：文字出现的那一帧图标就是进度环，两者共用同一个 state，物理上不可能一先一后

### 识别中图标「晚一拍」的真正原因（2026-12-03）
- 原因一：VoiceOrb 的 stage 里 `speakingNow`/`answering` 优先级高于识别，播报刚结束就说话时 phase 还在 answering，识别文字已出但图标仍是播报竖条，等 phase 回 listening 才切 → 改成识别态最高优先级
- 原因二：`drafting` 之前限定 `phase === 'listening'`，同样被 phase 卡住 → 去掉限制，只要有识别文字就切
- 原因三：进度环从 progress=0 开始，首帧几乎空白，看起来像没切 → 首帧直接点亮 3 段，间隔 80ms
- 现在：`drafting`（asrPartial 同一次 setState 置位）→ stage=recognizing，文字和图标同一帧，且不受上一轮播报残留影响

### 提示音统一门控 + AEC 真正启用（2026-12-03）
- 自问自答根因一：只有「我在」在 `beginListening` 里单独设了 ducking；「让我想想/正在识别/没听清/播报失败」走 `prompt()` 直接 `playSootheSound`，播放期间 VAD 照跑 → 提示音被识别成用户说话
- 统一：新增 `VoiceSession.playPromptMp3(key)`，所有提示 MP3（wake.ack / slow.* / *.failed 兜底）都走它：`setDucking(true, 8000)` → 播放 → `finally setDucking(false)`
- `sootheSounds.playMainBundle` 播放时也设 `currentSound`，`isAudioPlaying()` 对提示音同样成立
- 自问自答根因二：`startMic` 从未传 `useAec`，AEC 一直没启用（只影响判断没影响采集）。现在 `startMic(cb, isAecEnabled())` 用 AecMic（AVAudioEngine voice processing），失败自动回退 legacy 采集
- 新增 `micStream.isAecActive()`；`VoiceSession` 的播报期插话门槛改为 `isAecEnabled() && isAecActive()`——没有真 AEC 就不做播报期插话检测，避免把播报声当插话

### 识别中「看得到」的最终方案（2026-12-03）
- 一开口就切识别中：`vad.onSpeechStart` 直接 `setAsrState('recognizing')`（原来设 collecting，说话全程是声波，说完才闪一下进度环，用户看不到）
- 识别中至少展示 900ms：`enqueueUtterance` 里延迟切 success（只延迟 UI，不影响入队/LLM 时序）
- 进度环首帧 3 段 + 40ms/段（480ms 画满），画满后整体 opacity 呼吸，识别持续时图标一直有动静
- 状态标签（光球下方）也用 `asrSubState`：识别中时「正在听」变「识别中」
- 状态流转：唤醒等待=采集中(声波) → 开口=识别中(进度环) → 返回后再停 900ms → 识别完成 → 思考三点

### 播报期 KWS 打断 + 音量红线（2026-12-05，进行中）
- **音量是不可退让的红线**：任何改动让播报音量变小，立即全部回退，不留边调边试。用户明确「声音变小不能原谅」。
- **音量小的真正根因不是 AEC/AGC，是音频会话路由**：`PlayAndRecord` category 不带 `defaultToSpeaker` → 播放走语音通道（听筒）音量极小。系统 voice processing 的 AGC 已由 native 补丁 `RN_AGC_PATCH` 关掉（`voiceProcessingAGCEnabled=NO`，在 `node_modules/react-native-audio-api/ios/audioapi/ios/system/AudioEngine.mm`，重装依赖会丢）。
- **会话唯一管理者是 expo-audio 的 `setAudioModeAsync`**：`allowsRecording:true` + `interruptionMode:'mixWithOthers'` 会自动带 `defaultToSpeaker`（源码 `AudioModule.swift` 确认），音量正常且麦克风常开。`sootheSounds.ts` 绝不能再 `Sound.setCategory(...)` 覆盖会话（丢 defaultToSpeaker → 音量小）；`playerSetup.ts` 的 `setActive` 也必须带 `allowsRecording:true`，否则切回 Playback 关麦克风。
- **软件 AEC3（`react-native-aec3`）方案已彻底放弃**：平台 AEC 开时 AEC3 no-lock（erle 0.18）压近端人声；关时 lock 但播报声残留盖住唤醒词。十余轮失败，见项目记忆 `project_aec_bargein_deadend.md`。
- **新方案（分步验证）**：系统 voice processing（`react-native-audio-api` 的 `AudioRecorder({iosVoiceProcessing:true})`，硬件 AEC/NS，AGC 已关）输出干净音频直接喂 KWS，不叠加软件 AEC3。第一步先只统一会话配置保音量（当前进度），确认音量正常后再接采集测打断。
- 当前麦克风仍是 legacy 纯采集（`micStream.ts` 的 `startLegacy`），无任何 AEC；播报期打断只能点头像。
- **第一步已验证可行**：会话统一为 PlayAndRecord+defaultToSpeaker（去 `Sound.setCategory`、playerSetup 三处 allowsRecording:true），音量正常、唤醒正常。这部分改动保留（`playerSetup.ts`/`sootheSounds.ts`）。
- **第二步失败已回退**：接 `AudioRecorder({iosVoiceProcessing:true})` 采集直接喂 KWS 后，装机「唤醒不了了」。推测 voice processing 的输出格式/延迟与 KWS（sherpa-onnx 16k）不匹配，或系统 AEC 把近端唤醒词也压掉。不要再加回 `startVoiceMic`/VP 诊断，除非先解决「voice processing 输出能否被 KWS 正确消费」这个前置问题。
- 诊断（回退后已移除）：曾加 `isVoiceMicActive()`/`startVoiceMic()`、debug 行 `VP:ON/OFF`、`ansKws:N`、`VoiceSession.getAnswerKwsFrames()`。
- **第三步失败已回退**：把会话管理从 expo-audio 换成 react-native-audio-api 的 `AudioManager.setSystemOptions({mode:'voiceChat',options:['defaultToSpeaker','mixWithOthers']})`（voiceChat 才支持 voice processing），并把 playerSetup 所有 setAudioModeAsync 去掉、audioSession 注入改 no-op。结果装机「音量变小」——即使带 defaultToSpeaker + AGC 已关，**voiceChat mode 本身仍压播放音量**。确认：voiceChat 与「音量正常」底线不可兼得，不要再试 voiceChat mode。
- **结论（三条路全堵死）**：① 软件 AEC3 no-lock/残留；② 系统 voice processing + default mode 采集 → 唤醒失效；③ voiceChat mode → 音量变小。当前唯一可行：会话 PlayAndRecord+defaultToSpeaker（`066c0c1`）、legacy 纯采集无 AEC、播报期点头像打断。这是物理/系统限制，不是实现能绕过的。
- **2026-12-05 重试方案一/二/三再次全败（不要重复）**：
  - 方案一（平台 AEC 开 `iosVoiceProcessing:true` + AEC3 消残留）+ 补全 far-end 两契约 bug（播报结束 `stopPlaybackEcho()`、`playTtsPcm` 的 onended 超时兜底）→ 仍「唤醒不了」。
  - 方案二等价（measurement mode 禁系统 AEC/AGC + AEC3 软件消回声，用 `AudioManager.setSystemOptions({mode:'measurement'})` 实现，不需写原生）→ measurement mode **也压播放音量**（和 voiceChat 一样），装机音量变小。
  - 结论：iOS 上任何非 default mode（voiceChat / measurement）都压播放音量；default mode 下 voice processing 输入异常导致唤醒失效。**纯软件、不压音量、不唤醒失效、播报期 KWS 打断——四者不可兼得，确认无解**。别再试任何 AEC/mode/voice processing 组合。
