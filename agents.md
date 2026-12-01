# xiaoxiong-app 协作约定

## 项目

React Native 0.88.1 bare 工程，iOS / Android 双端。JS 入口 `index.js`，原生模块名固定为 `xiaoxiongApp`（RN 组件注册名），不要与应用显示名混淆。

## 统一配置（重要）

`app.config.json` 是应用身份与品牌的**唯一事实源**，同时驱动 iOS 与 Android：

- `appId`：两端共用的应用 ID（iOS `PRODUCT_BUNDLE_IDENTIFIER` / Android `applicationId`）
- `displayName`：应用显示名（iOS `CFBundleDisplayName` / Android `app_name`）
- `branding`：logo、启动页 logo、背景色、文字色、标题/副标题
- `ios.teamId`：签名团队 ID
- `environments`：`dev` / `test` / `pro` 三套环境，可覆盖 `appId`、`displayName`、`exportMethod` 等；由 `APP_ENV` 选择，默认 `pro`（正式）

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

## 统一构建 / 安装脚本

```bash
npm run build -- ios|android|all       # 默认 all
npm run install -- ios|android|all     # 默认 all，支持 USB 与 Wi-Fi
npm run deploy -- ios|android|all device       # 构建 + 安装
npm run deploy:appstore                        # App Store Connect
npm run deploy:market                          # Android 应用市场（AAB）
npm run deploy:github                          # GitHub Release
```

底层脚本：

- `scripts/build.sh [ios|android|all]`：统一构建入口，分发到 `build-ios-ipa.sh` / `build-android-apk.sh`
- `scripts/install.sh [ios|android|all] [iOS设备UDID]`：iOS 用 `devicectl`（USB 或已配对 Wi-Fi 设备；`IOS_DEVICE_UDID` / `IOS_DEVICE_NAME` 指定）；Android 用 `adb`，支持 `ANDROID_SERIAL=IP:5555`、`ANDROID_DEVICE_IP` 或 `INSTALL_WIRELESS=1` 自动 tcpip
- `scripts/deploy.sh [ios|android|all] [device|appstore|market|github]`：发布入口，**强制 `APP_ENV=pro` + Release 正式构建**，忽略外部的 dev/test/Debug 设置。`appstore` 需要 `APPSTORE_API_KEY_ID` / `APPSTORE_ISSUER_ID`；`market` 需要 `ANDROID_KEYSTORE` 等正式签名变量；支持多市场，`ANDROID_MARKET=google-play,huawei,xiaomi` 逗号分隔，每个市场可用 `ANDROID_MARKET_<大写名>_UPLOAD_URL` / `_TOKEN` 单独配置，或用 `ANDROID_MARKET_UPLOAD_URL` / `ANDROID_MARKET_TOKEN` 通用配置；Google Play 走 `GOOGLE_PLAY_JSON_KEY` + fastlane。`github` 需要 `GITHUB_TAG` 与已登录的 `gh`。可用 `DEPLOY_SKIP_BUILD=1` 复用已有产物。

也可以直接调用单端脚本：`npm run build:ios:ipa`、`npm run build:android:apk`、`npm run install:ios`、`npm run install:android`。

产物：`build/ios/export/xiaoxiongApp.ipa`、`build/android/app-release.apk`。完整环境变量清单见 `.env.example`，常用的有：

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `APP_ENV` | 环境 dev / test / pro | `pro` |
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
| `GITHUB_TAG` / `GITHUB_RELEASE_TITLE` | GitHub Release | 未设置 |

脚本会读取当前 shell 环境变量；如需从 `.env` 文件加载，先 `source .env`（或由 IDE/CI 注入）。

## iOS 打包细节

`build-ios-ipa.sh`：同步配置 → `pod install` → `xcodebuild archive`（自动签名、自动登记设备）→ 提取描述文件 → `exportArchive` → 校验签名。

网络无法下载 GitHub release 产物时，设置 `USE_LOCAL_SHERPA=1`：脚本会调用 `scripts/patch-sherpa-local.sh`（需设置 `SHERPA_XCFRAMEWORK_ZIP` 或 `APP_PRODUCT_ROOT`，不写死本机路径），把 `SHERPA_XCFRAMEWORK_ZIP` 指定的静态框架包解压到 `build/ios/vendor/`，并改写 `node_modules/@siteed/sherpa-onnx.rn` 的 podspec 改用该 xcframework。若 `pod install` 卡在 `repo.reactnative.dev` 的大包下载：设置 `RCT_USE_RN_DEP=0`、`RCT_USE_PREBUILT_RNCORE=0` 改为源码构建；Hermes 需先把 `hermes-ios-<version>-release.tar.gz` 下载到 `ios/Pods/hermes-engine-artifacts/`，并用 `HERMES_ENGINE_TARBALL_PATH` 指向它。


签名约束：本机 Apple 账号是**免费个人团队** `Z2T699MM6K`（xiao xiongx），只能出开发签名 IPA（7 天过期、需登记设备 UDID），**不能**做 App Store / TestFlight / Ad Hoc 分发。如需正式分发，必须提供付费 Developer 账号的 Team ID 与分发材料。

已登记真机：熊枭的 iPad，UDID `9b1d0ccbaa83186e870714982b75822a21035075`（iOS 16.7.16）。安装命令：

```bash
xcrun devicectl device install app --device 9b1d0ccbaa83186e870714982b75822a21035075 build/ios/export/xiaoxiongApp.ipa
```

## 其它命令

```bash
npm run type-check   # tsc --noEmit
npm run lint
npm test
npm start
```

## 注意事项

- Android `namespace` 保持 `com.xiaoxiongapp`（与 Kotlin 包名一致），只有 `applicationId` 随 `appId` 变化；不要改 namespace，否则 R 类会找不到。
- `app.json` 由同步脚本生成，`index.js` 从它读取 moduleName；无需手动改。
- 不使用 xcconfig 注入签名配置：`baseConfigurationReference` 会被 `pod install` 覆写，签名设置直接写在 `project.pbxproj` 的 build settings 里。
- `build/`、`Pods/`、`node_modules/` 已被 gitignore，打包产物不入库。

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
npm run build:js:fast    # 快速构建（仅 JS/资源改动，秒级）
```
