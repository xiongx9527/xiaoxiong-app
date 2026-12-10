#!/usr/bin/env bash
# 统一构建入口：bash scripts/build.sh [ios|android|all] [full|fast]
# 模式：full 完整构建（默认）；fast 仅重打 JS 并复用已有原生包（需先完整构建过一次）
# 也可用 --mode=full|fast 或 --mode full|fast 指定
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PLATFORM="all"
MODE="full"
MODE_NEXT=0
for arg in "$@"; do
  if [[ "$MODE_NEXT" == "1" ]]; then
    MODE="$arg"
    MODE_NEXT=0
    continue
  fi
  case "$arg" in
    ios|android|all) PLATFORM="$arg" ;;
    full|fast) MODE="$arg" ;;
    --mode=*) MODE="${arg#--mode=}" ;;
    --mode) MODE_NEXT=1 ;;
    *)
      echo "用法：$0 [ios|android|all] [full|fast]" >&2
      exit 2
      ;;
  esac
done
case "$MODE" in
  full|fast) ;;
  *) echo "模式必须是 full|fast" >&2; exit 2 ;;
esac

run_one() {
  local p="$1"
  if [[ "$MODE" == "fast" ]]; then
    case "$p" in
      ios) bash scripts/build-js-fast.sh ;;
      android) bash scripts/build-android-fast.sh ;;
    esac
  else
    case "$p" in
      ios) bash scripts/build-ios-ipa.sh ;;
      android) bash scripts/build-android-apk.sh ;;
    esac
  fi
}

case "$PLATFORM" in
  ios|android)
    run_one "$PLATFORM"
    ;;
  all)
    echo "===== 构建 iOS（${MODE}） ====="
    run_one ios
    echo "===== 构建 Android（${MODE}） ====="
    run_one android
    ;;
  *)
    echo "用法：$0 [ios|android|all] [full|fast]" >&2
    exit 2
    ;;
esac

echo ""
echo "构建产物："
ls -lh "$ROOT/build/ios/export/"*.ipa 2>/dev/null || true
ls -lh "$ROOT/build/android/"*.apk 2>/dev/null || true
