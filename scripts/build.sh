#!/usr/bin/env bash
# 统一构建入口：bash scripts/build.sh [ios|android|all]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PLATFORM="${1:-all}"

case "$PLATFORM" in
  ios)
    bash scripts/build-ios-ipa.sh
    ;;
  android)
    bash scripts/build-android-apk.sh
    ;;
  all)
    echo "===== 构建 iOS ====="
    bash scripts/build-ios-ipa.sh
    echo "===== 构建 Android ====="
    bash scripts/build-android-apk.sh
    ;;
  *)
    echo "用法：$0 [ios|android|all]" >&2
    exit 2
    ;;
esac

echo ""
echo "构建产物："
ls -lh "$ROOT/build/ios/export/"*.ipa 2>/dev/null || true
ls -lh "$ROOT/build/android/"*.apk 2>/dev/null || true
