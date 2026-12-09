#!/bin/bash
# 快速打包：仅重打 JS bundle 并替换进已有 .app，跳过 xcodebuild archive（适合纯 JS/资源改动）
# 用法：bash scripts/build-js-fast.sh [--install]
set -e
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SCHEME="xiaoxiongApp"
ARCHIVE="${IOS_ARCHIVE_PATH:-$ROOT/build/ios/$SCHEME.xcarchive}"
APP="$ARCHIVE/Products/Applications/$SCHEME.app"
[[ -d "$APP" ]] || { echo "找不到已归档的 .app，请先完整构建一次：npm run build:ios:ipa" >&2; exit 1; }

echo "==> [1/5] 生成 JS bundle"
BUNDLE_DIR="$ROOT/build/ios/fast-bundle"
rm -rf "$BUNDLE_DIR" && mkdir -p "$BUNDLE_DIR"
npx react-native bundle --platform ios --dev false --entry-file index.js \
  --bundle-output "$BUNDLE_DIR/main.jsbundle" --assets-dest "$BUNDLE_DIR/assets" >/dev/null

echo "==> [2/5] 编译 Hermes 字节码（完整构建的 .app 里是字节码，不能直接塞纯 JS）"
HERMESC="$ROOT/node_modules/hermes-compiler/hermesc/osx-bin/hermesc"
[[ -x "$HERMESC" ]] || HERMESC="$(find "$ROOT/node_modules/hermes-compiler/hermesc" -type f -name 'hermesc' -perm -u+x 2>/dev/null | head -1 || true)"
[[ -n "$HERMESC" && -x "$HERMESC" ]] || { echo "找不到 hermesc，请确认 hermes-compiler 已安装" >&2; exit 1; }
"$HERMESC" -emit-binary -out "$BUNDLE_DIR/main.hbc" "$BUNDLE_DIR/main.jsbundle" >/dev/null 2>&1

echo "==> [3/5] 复制 .app 并替换 bundle"
TMP="$ROOT/build/ios/fast-payload"
rm -rf "$TMP" && mkdir -p "$TMP"
cp -a "$APP" "$TMP/$SCHEME.app"
cp "$BUNDLE_DIR/main.hbc" "$TMP/$SCHEME.app/main.jsbundle"
# 复制资源（图片等）
if [ -d "$BUNDLE_DIR/assets" ]; then
  cp -a "$BUNDLE_DIR/assets/." "$TMP/$SCHEME.app/" 2>/dev/null || true
fi
# 按 APP_ENV 覆盖 bundle id / 显示名 / scheme。
# 关键：改 bundle id 需要该环境的 provisioning profile（Xcode 登录后完整构建生成）。
# 归档 .app 自带 profile（初次完整构建时的环境），若快构改了 bundle id 却没有对应 profile，
# 安装会报 0xe8008015。因此默认保持归档原生身份（只换 JS），可安装；
# 只有 IOS_OVERRIDE_BUNDLE_ID=1 且归档已换成对应环境（已完整构建过）时才覆盖。
APP_ENV="${APP_ENV:-dev}"
OVERRIDE_BID="${IOS_OVERRIDE_BUNDLE_ID:-0}"
read -r TARGET_BUNDLE_ID TARGET_DISPLAY_NAME TARGET_SCHEME < <(APP_ENV="$APP_ENV" python3 -c '
import json, os
c = json.load(open("app.config.json"))
e = os.environ["APP_ENV"]
env = c.get("environments", {}).get(e, {})
scheme = {"dev": "xiaoxiongapp-dev", "test": "xiaoxiongapp-test"}.get(e, "xiaoxiongapp")
print(env.get("appId") or c.get("appId", ""), env.get("displayName") or c.get("displayName", ""), scheme)
')
if [[ "$OVERRIDE_BID" == "1" ]]; then
  # 完整覆盖：bundle id / 显示名 / scheme / app.json env 全按 APP_ENV
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $TARGET_BUNDLE_ID" "$TMP/$SCHEME.app/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName $TARGET_DISPLAY_NAME" "$TMP/$SCHEME.app/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleURLTypes:0:CFBundleURLName $TARGET_SCHEME" "$TMP/$SCHEME.app/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleURLTypes:0:CFBundleURLSchemes:0 $TARGET_SCHEME" "$TMP/$SCHEME.app/Info.plist"
  python3 - "$APP_ENV" <<'PYEOF'
import json, sys
p = 'app.json'
env = sys.argv[1]
c = json.load(open('app.config.json'))
d = json.load(open(p))
d['env'] = env
d['displayName'] = c.get('environments', {}).get(env, {}).get('displayName') or c.get('displayName', d.get('displayName', ''))
open(p, 'w').write(json.dumps(d, ensure_ascii=False, indent=2) + '\n')
PYEOF
  echo "    完整覆盖 -> $TARGET_BUNDLE_ID / $TARGET_SCHEME ($APP_ENV)"
else
  # 保持归档原生身份：从 embedded.mobileprovision 读出归档实际 bundle id，
  # 并把 APP_ENV 校正为该 bundle id 对应环境，确保 JS 层 redirect_uri 与注册 scheme 一致。
  ARCHIVED_BID="$(python3 - "$APP/embedded.mobileprovision" <<'PYEOF'
import plistlib, re, sys
data = open(sys.argv[1], 'rb').read()
m = re.search(rb'<plist[^>]*>.*?</plist>', data, re.S)
if m:
    d = plistlib.loads(m.group(0))
    aid = d.get('application-identifier') or d.get('Entitlements', {}).get('application-identifier', '')
    print(aid.split('.', 1)[1] if '.' in aid else aid)
PYEOF
)"
  ARCHIVED_ENV="$(python3 - "$ARCHIVED_BID" <<'PYEOF'
import json, sys
c = json.load(open('app.config.json'))
bid = sys.argv[1]
for k, v in c.get('environments', {}).items():
    if v.get('appId') == bid:
        print(k); break
else:
    print('pro' if bid == c.get('appId') else 'dev')
PYEOF
)"
  APP_ENV="$ARCHIVED_ENV"
  python3 - "$APP_ENV" <<'PYEOF'
import json, sys
p = 'app.json'
env = sys.argv[1]
c = json.load(open('app.config.json'))
d = json.load(open(p))
d['env'] = env
d['displayName'] = c.get('environments', {}).get(env, {}).get('displayName') or c.get('displayName', d.get('displayName', ''))
open(p, 'w').write(json.dumps(d, ensure_ascii=False, indent=2) + '\n')
PYEOF
  echo "    保持归档身份 -> $ARCHIVED_BID ($APP_ENV)"
fi

echo "==> [4/5] 重新签名"
IDENTITY="${IOS_SIGN_IDENTITY:-Apple Development: 348953327@qq.com (MTRVN85Z2Q)}"
TEAM="${IOS_TEAM_ID:-Z2T699MM6K}"
# framework 保持原签名（archive 里已正确签名，不要 --deep 重复签）
# 仅重新签名主可执行。用 python 生成干净的 entitlements，application-identifier 显式带新 bundle id。
ENTITLES="$ROOT/build/ios/fast-entitlements.plist"
SIGN_BID="$([[ "$OVERRIDE_BID" == "1" ]] && echo "${TARGET_BUNDLE_ID:-com.xiongxiao.xiaoxiongapp}" || echo "${ARCHIVED_BID:-com.xiongxiao.xiaoxiongapp}")"
python3 - "$ENTITLES" "$TEAM" "$SIGN_BID" <<'PYEOF'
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

echo "==> [5/5] 打包 IPA"
IPA_DIR="${IOS_EXPORT_DIR:-$ROOT/build/ios/export}"
mkdir -p "$IPA_DIR"
APP_VERSION="$(python3 -c 'import json;print(json.load(open("app.config.json"))["version"])')"
ENV_SUFFIX="$([[ "$APP_ENV" == "pro" ]] && echo "" || echo "-$APP_ENV")"
IPA="$IPA_DIR/${IPA_NAME:-$SCHEME-$APP_VERSION$ENV_SUFFIX}.ipa"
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
