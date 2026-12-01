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

echo "==> [3/4] 重新签名"
IDENTITY="${IOS_SIGN_IDENTITY:-Apple Development: 348953327@qq.com (MTRVN85Z2Q)}"
TEAM="${IOS_TEAM_ID:-Z2T699MM6K}"
BUNDLE_ID="$(python3 -c 'import json;print(json.load(open("app.config.json"))["appId"])')"
# framework 保持原签名（archive 里已正确签名，不要 --deep 重复签）
# 仅重新签名主可执行，导出原 entitlements 保持权限一致
ENTITLES="$ROOT/build/ios/fast-entitlements.plist"
codesign -d --entitlements ":$ENTITLES" "$APP" 2>/dev/null || true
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
