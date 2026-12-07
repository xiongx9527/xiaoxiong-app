#!/bin/bash
# 快速打包：仅重打 JS bundle 并替换进已有 .app，跳过 xcodebuild archive（适合纯 JS/资源改动）
# 用法：bash scripts/build-js-fast.sh [--install]
set -e
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SCHEME="xiaoxiongApp"
APP="$ROOT/build/ios/$SCHEME.xcarchive/Products/Applications/$SCHEME.app"
[[ -d "$APP" ]] || { echo "找不到已归档的 .app，请先完整构建一次：npm run build:ios:ipa" >&2; exit 1; }

echo "==> [1/4] 生成 JS bundle"
BUNDLE_DIR="$ROOT/build/ios/fast-bundle"
rm -rf "$BUNDLE_DIR" && mkdir -p "$BUNDLE_DIR"
npx react-native bundle --platform ios --dev false --entry-file index.js \
  --bundle-output "$BUNDLE_DIR/main.jsbundle" --assets-dest "$BUNDLE_DIR/assets" >/dev/null

echo "==> [2/4] 复制 .app 并替换 bundle"
TMP="$ROOT/build/ios/fast-payload"
rm -rf "$TMP" && mkdir -p "$TMP"
cp -a "$APP" "$TMP/$SCHEME.app"
cp "$BUNDLE_DIR/main.jsbundle" "$TMP/$SCHEME.app/main.jsbundle"
# 复制资源（图片等）
if [ -d "$BUNDLE_DIR/assets" ]; then
  cp -a "$BUNDLE_DIR/assets/." "$TMP/$SCHEME.app/" 2>/dev/null || true
fi
# 按 APP_ENV 覆盖 bundle id（默认 dev），与完整构建/config:sync 行为一致。
# 归档里的 .app 是 pro 的，快构只换 JS，不跑 config:sync，这里补上 plist 覆盖。
APP_ENV="${APP_ENV:-dev}"
read -r TARGET_BUNDLE_ID TARGET_DISPLAY_NAME TARGET_SCHEME < <(APP_ENV="$APP_ENV" python3 -c '
import json, os
c = json.load(open("app.config.json"))
e = os.environ["APP_ENV"]
env = c.get("environments", {}).get(e, {})
scheme = {"dev": "xiaoxiongapp-dev", "test": "xiaoxiongapp-test"}.get(e, "xiaoxiongapp")
print(env.get("appId") or c.get("appId", ""), env.get("displayName") or c.get("displayName", ""), scheme)
')
if [[ -n "$TARGET_BUNDLE_ID" ]]; then
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $TARGET_BUNDLE_ID" "$TMP/$SCHEME.app/Info.plist"
  echo "    bundle id -> $TARGET_BUNDLE_ID ($APP_ENV)"
fi
if [[ -n "$TARGET_DISPLAY_NAME" ]]; then
  /usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName $TARGET_DISPLAY_NAME" "$TMP/$SCHEME.app/Info.plist"
  echo "    display name -> $TARGET_DISPLAY_NAME"
fi
# OAuth 回调 scheme 按环境隔离：每个 App 只注册自己那一个，避免三环境共存时回调串台
/usr/libexec/PlistBuddy -c "Set :CFBundleURLTypes:0:CFBundleURLName $TARGET_SCHEME" "$TMP/$SCHEME.app/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleURLTypes:0:CFBundleURLSchemes:0 $TARGET_SCHEME" "$TMP/$SCHEME.app/Info.plist"
echo "    oauth scheme -> $TARGET_SCHEME"
# 同步 app.json 的 env 字段：JS 层 APP_ENV 从它读取，决定 redirect_uri 用哪个 scheme
python3 - "$APP_ENV" <<'PYEOF'
import json, sys
p = 'app.json'
d = json.load(open(p))
d['env'] = sys.argv[1]
open(p, 'w').write(json.dumps(d, ensure_ascii=False, indent=2) + '\n')
PYEOF

echo "==> [3/4] 重新签名"
IDENTITY="${IOS_SIGN_IDENTITY:-Apple Development: 348953327@qq.com (MTRVN85Z2Q)}"
TEAM="${IOS_TEAM_ID:-Z2T699MM6K}"
# framework 保持原签名（archive 里已正确签名，不要 --deep 重复签）
# 仅重新签名主可执行。用 python 生成干净的 entitlements，application-identifier 显式带新 bundle id。
ENTITLES="$ROOT/build/ios/fast-entitlements.plist"
python3 - "$ENTITLES" "$TEAM" "${TARGET_BUNDLE_ID:-com.xiongxiao.xiaoxiongapp}" <<'PYEOF'
import plistlib, sys
path, team, bid = sys.argv[1], sys.argv[2], sys.argv[3]
d = {
    'application-identifier': f'{team}.{bid}',
    'com.apple.developer.team-identifier': team,
    'get-task-allow': True,
}
with open(path, 'wb') as f:
    plistlib.dump(d, f)
print('    entitlements ->', d['application-identifier'])
PYEOF
if [[ -f "$ENTITLES" ]]; then
  codesign --force --sign "$IDENTITY" --timestamp=none --entitlements "$ENTITLES" "$TMP/$SCHEME.app/$SCHEME"
else
  codesign --force --sign "$IDENTITY" --timestamp=none "$TMP/$SCHEME.app/$SCHEME"
fi

echo "==> [4/4] 打包 IPA"
IPA_DIR="$ROOT/build/ios/export"
mkdir -p "$IPA_DIR"
IPA="$IPA_DIR/$SCHEME.ipa"
rm -f "$IPA"
# IPA 必须是 Payload/<App>.app 结构，否则 iOS 安装器报 0xe8000067
mkdir -p "$TMP/Payload"
rm -rf "$TMP/Payload/$SCHEME.app"
mv "$TMP/$SCHEME.app" "$TMP/Payload/$SCHEME.app"
(cd "$TMP" && zip -qry "$IPA" Payload)
echo "完成：$IPA ($(du -h "$IPA" | cut -f1))"

if [[ "${1:-}" == "--install" ]]; then
  echo "==> 安装到设备"
  UDID="${IOS_DEVICE_UDID:-9b1d0ccbaa83186e870714982b75822a21035075}"
  # 覆盖安装（不卸载），保留证书信任
  ios-deploy -b "$IPA" -i "$UDID" 2>&1 | grep -E "InstallComplete|ERROR" | head -2
  # 安装后自动启动（noinstall + justlaunch，避免 lldb 改变时序）
  echo "==> 自动启动 App"
  APP_PATH="$TMP/Payload/$SCHEME.app"
  python3 - "$UDID" "$APP_PATH" <<'PYEOF'
import subprocess, sys
udid, app = sys.argv[1], sys.argv[2]
subprocess.Popen(['ios-deploy', '-m', '-L', '-b', app, '-i', udid],
                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
PYEOF
fi
