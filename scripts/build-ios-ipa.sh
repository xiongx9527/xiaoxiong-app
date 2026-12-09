#!/usr/bin/env bash
# 构建 iOS 开发签名 IPA（个人免费团队）
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# 从统一配置读取 App ID / Team ID，避免脚本里写死
APP_ID="${APP_ID:-$(python3 -c 'import json;print(json.load(open("app.config.json"))["appId"])')}"
TEAM_ID="${IOS_TEAM_ID:-${TEAM_ID:-$(python3 -c 'import json;print(json.load(open("app.config.json"))["ios"]["teamId"])')}}"
SCHEME="${SCHEME:-xiaoxiongApp}"
IOS_CONFIGURATION="${IOS_CONFIGURATION:-Release}"
IOS_SDK="${IOS_SDK:-iphoneos}"
WORKSPACE="${IOS_WORKSPACE:-$ROOT/ios/$SCHEME.xcworkspace}"
ARCHIVE="${IOS_ARCHIVE_PATH:-$ROOT/build/ios/$SCHEME.xcarchive}"
EXPORT_DIR="${IOS_EXPORT_DIR:-$ROOT/build/ios/export}"
APP_ENV="${APP_ENV:-dev}"
APP_VERSION="$(APP_ENV="$APP_ENV" python3 -c 'import json;print(json.load(open("app.config.json"))["version"])')"
ENV_SUFFIX="$([[ "$APP_ENV" == "pro" ]] && echo "" || echo "-$APP_ENV")"
IPA="$EXPORT_DIR/${IPA_NAME:-$SCHEME-$APP_VERSION$ENV_SUFFIX}.ipa"
EXTRA_XCODEBUILD_FLAGS="${XCODEBUILD_FLAGS:-}"
if [[ -z "${EXPORT_METHOD:-}" ]]; then
  EXPORT_METHOD="$(APP_ENV="$APP_ENV" python3 -c '
import json, os
c = json.load(open("app.config.json"))
env = os.environ.get("APP_ENV", "dev")
print(c.get("environments", {}).get(env, {}).get("exportMethod", "development"))
')"
fi

echo "==> [1/6] 检查依赖与同步配置"
if [[ ! -d node_modules/react-native ]]; then
  echo "缺少 node_modules，请先执行 npm ci" >&2
  exit 1
fi
bash scripts/sync_app_config.sh

echo "==> [2/6] 安装 CocoaPods 依赖"
if [[ "${USE_LOCAL_SHERPA:-0}" == "1" ]]; then
  bash scripts/patch-sherpa-local.sh
fi
if [[ "${SKIP_POD_INSTALL:-0}" == "1" ]]; then
  echo "SKIP_POD_INSTALL=1，跳过 pod install"
elif [[ -f Gemfile.lock ]] && bundle check >/dev/null 2>&1; then
  (cd ios && bundle exec pod install)
else
  echo "Gemfile 依赖未就绪，使用系统 CocoaPods（避免联网安装）"
  POD_BIN="${POD_BIN:-/Users/xiongxiao/.gem/ruby/2.6.0/bin/pod}"
  if [[ ! -x "$POD_BIN" ]]; then
    echo "找不到 pod 可执行文件，请设置 POD_BIN" >&2
    exit 1
  fi
  "$POD_BIN" install --project-directory="$ROOT/ios"
fi
# pod install 会改 pbxproj（新增原生模块引用等），此时不能用 --check 严格比对，
# 否则会把 pod 的合法改动误判为不一致。改为普通同步写入。
bash scripts/sync_app_config.sh

# Xcode 26 / Swift 6 严格并发：patch expo-modules-jsi（幂等，npm ci 后需重打）
bash scripts/patch-expo-jsi-concurrency.sh

echo "==> [3/6] Archive（自动签名 + 自动登记已连接设备）"
mkdir -p "$(dirname "$ARCHIVE")"
xcodebuild clean archive \
  -workspace "$WORKSPACE" \
  -scheme "$SCHEME" \
  -configuration "$IOS_CONFIGURATION" \
  -sdk "$IOS_SDK" \
  -archivePath "$ARCHIVE" \
  CODE_SIGN_STYLE=Automatic \
  DEVELOPMENT_TEAM="$TEAM_ID" \
  -allowProvisioningUpdates \
  -allowProvisioningDeviceRegistration \
  $EXTRA_XCODEBUILD_FLAGS \
  2>&1 | tee "$ROOT/build/ios/archive.log"

echo "==> [4/6] 从 archive 提取真实描述文件名称"
APP_BUNDLE="$(find "$ARCHIVE/Products/Applications" -maxdepth 1 -name '*.app' -print -quit)"
if [[ -z "$APP_BUNDLE" ]]; then
  echo "archive 中未找到 .app" >&2
  exit 1
fi
security cms -D -i "$APP_BUNDLE/embedded.mobileprovision" > "$ROOT/build/ios/profile.plist"
PROFILE_NAME="$(/usr/libexec/PlistBuddy -c 'Print :Name' "$ROOT/build/ios/profile.plist")"
echo "    profile: $PROFILE_NAME"

EXPORT_METHOD="${EXPORT_METHOD:-development}"
EXPORT_OPTIONS="${EXPORT_OPTIONS_PLIST:-$ROOT/build/ios/exportOptions.plist}"
if [[ -z "${EXPORT_OPTIONS_PLIST:-}" ]]; then
python3 - "$APP_ID" "$TEAM_ID" "$PROFILE_NAME" "$EXPORT_METHOD" "$EXPORT_OPTIONS" <<'PY'
import plistlib, sys
app_id, team_id, profile, method, out = sys.argv[1:6]
options = {
    "method": method,
    "teamID": team_id,
    "signingStyle": "automatic",
    "compileBitcode": False,
    "provisioningProfiles": {app_id: profile},
}
with open(out, "wb") as f:
    plistlib.dump(options, f)
PY
else
  echo "使用自定义 exportOptionsPlist：$EXPORT_OPTIONS"
fi

echo "==> [5/6] 导出 IPA"
mkdir -p "$EXPORT_DIR"
if ! xcodebuild -exportArchive \
  -archivePath "$ARCHIVE" \
  -exportPath "$EXPORT_DIR" \
  -exportOptionsPlist "$EXPORT_OPTIONS" \
  -allowProvisioningUpdates \
  2>&1 | tee "$ROOT/build/ios/export.log"; then
  echo "exportArchive 失败，使用已签名 .app 兜底打包" >&2
  PAYLOAD="$ROOT/build/ios/ipa-payload"
  rm -rf "$PAYLOAD"
  mkdir -p "$PAYLOAD/Payload"
  cp -R "$APP_BUNDLE" "$PAYLOAD/Payload/"
  (cd "$PAYLOAD" && zip -qry "$IPA" Payload)
else
  # export 成功：xcodebuild 导出名固定为 $SCHEME.ipa，按 IPA_NAME 改名
  EXPORTED="$EXPORT_DIR/$SCHEME.ipa"
  if [[ -f "$EXPORTED" && "$EXPORTED" != "$IPA" ]]; then
    mv -f "$EXPORTED" "$IPA"
    echo "    IPA 改名: $(basename "$EXPORTED") -> $(basename "$IPA")"
  fi
fi

if [[ ! -f "$IPA" ]]; then
  echo "IPA 未生成" >&2
  exit 1
fi

echo "==> [6/6] 校验签名"
codesign -dv --verbose=4 "$APP_BUNDLE" 2>&1 | grep -E "Authority|TeamIdentifier|Identifier|Signature" | head -10 || true
unzip -l "$IPA" | grep -E "Payload/.*\.app/Info.plist" | head -3 || true

echo ""
echo "完成：$IPA"
echo "安装到设备（UDID 默认自动检测，可用 IOS_DEVICE_UDID 指定）："
echo "  npm run install:ios"
