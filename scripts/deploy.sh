#!/usr/bin/env bash
# 统一发布入口（仅发布渠道：github / appstore / 应用市场；装机请用 install）
# 用法：bash scripts/deploy.sh [ios|android|all] [github|appstore|market] [dev|test|pro] [--build]
# 第三个参数（或 DEPLOY_ENV）选环境，默认 dev；appstore/market 只允许 pro
# --build / -b：强制构建（覆盖 DEPLOY_SKIP_BUILD=1）；发布默认本身就会构建
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# 解析参数：--build/-b 表示强制构建（覆盖 DEPLOY_SKIP_BUILD）；其余依次为 平台、目标、环境
SKIP_BUILD="${DEPLOY_SKIP_BUILD:-0}"
ARGS=()
for arg in "$@"; do
  case "$arg" in
    --build|-b) SKIP_BUILD=0 ;;
    *) ARGS+=("$arg") ;;
  esac
done
PLATFORM="${DEPLOY_PLATFORM:-${ARGS[0]:-all}}"
TARGET="${DEPLOY_TARGET:-${ARGS[1]:-github}}"
ENV="${DEPLOY_ENV:-${ARGS[2]:-dev}}"

die() { echo "ERROR: $*" >&2; exit 1; }

case "$PLATFORM" in ios|android|all) ;; *) die "平台必须是 ios|android|all" ;; esac
case "$TARGET" in github|appstore|market) ;; *) die "目标必须是 github|appstore|market（装机请用 npm run install）" ;; esac
case "$ENV" in dev|test|pro) ;; *) die "环境必须是 dev|test|pro" ;; esac
if [[ "$TARGET" == "appstore" || "$TARGET" == "market" ]] && [[ "$ENV" != "pro" ]]; then
  die "appstore / market 目标只支持 pro 环境"
fi

# 按环境发布：Release 构建；环境由第三个参数决定
export APP_ENV="$ENV"
export IOS_CONFIGURATION=Release
export IOS_SDK=iphoneos
export ANDROID_TASK=assembleRelease

DEPLOY_ENV="${APP_ENV:-dev}"
DEPLOY_VER="$(python3 -c 'import json;print(json.load(open("app.config.json"))["version"])')"
DEPLOY_SFX="$([[ "$DEPLOY_ENV" == "pro" ]] && echo "" || echo "-$DEPLOY_ENV")"
IPA="$ROOT/build/ios/export/xiaoxiongApp-$DEPLOY_VER$DEPLOY_SFX.ipa"
APK="$ROOT/build/android/xiaoxiongApp-$DEPLOY_VER$DEPLOY_SFX.apk"
AAB="$ROOT/build/android/xiaoxiongApp-$DEPLOY_VER$DEPLOY_SFX.aab"

build_for() {
  [[ "$SKIP_BUILD" == "1" ]] && { echo "跳过构建"; return; }
  case "$1" in
    ios) bash scripts/build.sh ios ;;
    android) bash scripts/build.sh android ;;
    all) bash scripts/build.sh all ;;
  esac
}

deploy_appstore() {
  [[ "$PLATFORM" == "android" ]] && die "appstore 目标只支持 ios"
  : "${APPSTORE_API_KEY_ID:?发布到 App Store 需要 APPSTORE_API_KEY_ID}"
  : "${APPSTORE_ISSUER_ID:?发布到 App Store 需要 APPSTORE_ISSUER_ID}"
  echo "==> 构建 App Store 分发包"
  [[ "$SKIP_BUILD" == "1" ]] || EXPORT_METHOD=app-store bash scripts/build-ios-ipa.sh
  [[ -f "$IPA" ]] || die "缺少 IPA：$IPA"
  echo "==> 上传 App Store Connect"
  xcrun altool --upload-app \
    -f "$IPA" -t ios \
    --apiKey "$APPSTORE_API_KEY_ID" \
    --apiIssuer "$APPSTORE_ISSUER_ID"
  echo "上传完成，请在 App Store Connect 检查构建处理结果。"
}

deploy_market() {
  [[ "$PLATFORM" == "ios" ]] && die "market 目标只支持 android"
  echo "==> 构建 Android 正式发布包（AAB，Release 签名）"
  : "${ANDROID_KEYSTORE:?正式发布需要 ANDROID_KEYSTORE 指向生产 keystore}"
  : "${ANDROID_KEYSTORE_PASSWORD:?正式发布需要 ANDROID_KEYSTORE_PASSWORD}"
  : "${ANDROID_KEY_ALIAS:?正式发布需要 ANDROID_KEY_ALIAS}"
  : "${ANDROID_KEY_PASSWORD:?正式发布需要 ANDROID_KEY_PASSWORD}"
  export BUILD_FORMAT=aab
  export ANDROID_TASK=bundleRelease
  [[ "$SKIP_BUILD" == "1" ]] || bash scripts/build.sh android
  [[ -f "$AAB" ]] || die "缺少 AAB：$AAB"

  # 可同时发布多个市场，逗号分隔：ANDROID_MARKET=google-play,huawei,xiaomi
  local markets="${ANDROID_MARKET:-google-play}"
  local IFS=','
  for market in $markets; do
    market="$(echo "$market" | xargs)"
    [[ -n "$market" ]] || continue
    upper="$(echo "$market" | tr '[:lower:]-' '[:upper:]_')"
    url_var="ANDROID_MARKET_${upper}_UPLOAD_URL"
    token_var="ANDROID_MARKET_${upper}_TOKEN"
    url="${!url_var:-${ANDROID_MARKET_UPLOAD_URL:-}}"
    token="${!token_var:-${ANDROID_MARKET_TOKEN:-}}"

    if [[ "$market" == "google-play" && -n "${GOOGLE_PLAY_JSON_KEY:-}" ]] && command -v fastlane >/dev/null 2>&1; then
      echo "==> [$market] fastlane supply 上传 Google Play"
      fastlane supply \
        --aab "$AAB" \
        --json_key "$GOOGLE_PLAY_JSON_KEY" \
        --package_name "${APP_ID:-$(python3 -c 'import json;print(json.load(open("app.config.json"))["appId"])')}" \
        --track "${ANDROID_TRACK:-internal}"
    elif [[ -n "$url" ]]; then
      echo "==> [$market] 上传至自定义接口"
      curl -fsS -X PUT -T "$AAB" \
        -H "Authorization: Bearer $token" \
        "$url"
    else
      die "市场 [$market] 未配置上传方式：请设置 ${url_var}（或通用 ANDROID_MARKET_UPLOAD_URL）；Google Play 可设置 GOOGLE_PLAY_JSON_KEY"
    fi
  done
}

deploy_github() {
  command -v gh >/dev/null 2>&1 || die "需要安装 GitHub CLI（gh）并先 gh auth login"
  build_for "$PLATFORM"

  # tag 按环境区分：pro=v1.0.0（正式），dev=v1.0.0-dev / test=v1.0.0-test（预发布）
  local version
  version="$(python3 -c 'import json; print(json.load(open("app.config.json"))["version"])')"
  local tag="${GITHUB_TAG:-v${version}}"
  [[ "$ENV" != "pro" ]] && tag="${tag}-${ENV}"

  local assets=()
  [[ -f "$IPA" ]] && assets+=("$IPA")
  [[ -f "$APK" ]] && assets+=("$APK")
  [[ -f "$AAB" ]] && assets+=("$AAB")
  [[ ${#assets[@]} -gt 0 ]] || die "没有可发布的构建产物"

  if gh release view "$tag" >/dev/null 2>&1; then
    echo "==> 上传资源到已有 Release ${tag}（环境=${ENV}）"
    gh release upload "$tag" "${assets[@]}" --clobber
  else
    echo "==> 创建 Release ${tag}（环境=${ENV}）"
    local extra=()
    [[ "$ENV" != "pro" ]] && extra+=(--prerelease)
    gh release create "$tag" "${assets[@]}" \
      --title "${GITHUB_RELEASE_TITLE:-$tag ($ENV)}" \
      --generate-notes ${extra[@]+"${extra[@]}"}
  fi
}

case "$TARGET" in
  appstore) deploy_appstore ;;
  market) deploy_market ;;
  github) deploy_github ;;
esac

echo ""
echo "发布完成：平台=$PLATFORM 目标=$TARGET 环境=$ENV"
