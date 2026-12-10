#!/usr/bin/env bash
# 构建 Android 产物：APK 或 AAB（BUILD_FORMAT=apk|aab）
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

BUILD_FORMAT="${BUILD_FORMAT:-apk}"
if [[ "$BUILD_FORMAT" == "aab" ]]; then
  ANDROID_TASK="${ANDROID_TASK:-bundleRelease}"
else
  ANDROID_TASK="${ANDROID_TASK:-assembleRelease}"
fi
GRADLE_FLAGS="${GRADLE_FLAGS:---no-daemon}"
APP_ENV="${APP_ENV:-dev}"
APP_VERSION="$(APP_ENV="$APP_ENV" python3 -c 'import json;print(json.load(open("app.config.json"))["version"])')"
ENV_SUFFIX="$([[ "$APP_ENV" == "pro" ]] && echo "" || echo "-$APP_ENV")"
ARTIFACT_OUTPUT="${APK_OUTPUT:-$ROOT/build/android/xiaoxiongApp-$APP_VERSION$ENV_SUFFIX.$BUILD_FORMAT}"

echo "==> [1/5] 检查 Android SDK"
if [[ -z "${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}" ]]; then
  echo "提示：未设置 ANDROID_HOME / ANDROID_SDK_ROOT，Gradle 可能使用 local.properties 或失败" >&2
fi

echo "==> [2/5] 同步统一配置"
bash scripts/sync_app_config.sh

echo "==> [3/5] 兼容处理：第三方库 build.gradle 的 jcenter() → mavenCentral()"
# react-native-microphone-stream 等老库仍用 jcenter()，Gradle 9 已移除该方法。
# 在 node_modules 原地幂等替换（npm ci 后需重跑本脚本，构建每次都会执行）。
MIC_GRADLE="$ROOT/node_modules/react-native-microphone-stream/android/build.gradle"
if [[ -f "$MIC_GRADLE" ]] && grep -q 'jcenter()' "$MIC_GRADLE"; then
  sed -i '' 's/jcenter()/mavenCentral()/g' "$MIC_GRADLE"
  echo "    已替换 $MIC_GRADLE 的 jcenter()"
fi

echo "==> [4/5] Gradle 构建（${ANDROID_TASK}）"
(cd android && ./gradlew "$ANDROID_TASK" $GRADLE_FLAGS)

echo "==> [5/5] 收集产物（${BUILD_FORMAT}）"
SRC="$ROOT/android/app/build/outputs/$BUILD_FORMAT/release/app-release.$BUILD_FORMAT"
if [[ ! -f "$SRC" ]]; then
  SRC="$(find "$ROOT/android/app/build/outputs/$BUILD_FORMAT" -name "*.$BUILD_FORMAT" -print -quit 2>/dev/null || true)"
fi
if [[ -z "$SRC" || ! -f "$SRC" ]]; then
  echo "未找到 $BUILD_FORMAT 产物" >&2
  exit 1
fi
mkdir -p "$(dirname "$ARTIFACT_OUTPUT")"
cp "$SRC" "$ARTIFACT_OUTPUT"
echo "完成：$ARTIFACT_OUTPUT"
