#!/usr/bin/env bash
# 回滚重发：从 GitHub Release 下载指定 tag 的产物，复用产物重新发布到目标渠道。
# 用法：bash scripts/rollback.sh [ios|android|all] [github|appstore|market] [tag] [--dry-run] [--yes]
# 前提：该 tag 的 Release 里包含对应平台的构建产物（ipa / apk / aab）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PLATFORM="all"
TARGET="github"
DRY_RUN=0
YES=0
ARGS=()
for arg in "$@"; do
  case "$arg" in
    ios|android|all) PLATFORM="$arg" ;;
    github|appstore|market) TARGET="$arg" ;;
    --dry-run|-n) DRY_RUN=1 ;;
    --yes|-y) YES=1 ;;
    *) ARGS+=("$arg") ;;
  esac
done

ENV="${APP_ENV:-dev}"
VERSION="$(python3 -c 'import json;print(json.load(open("app.config.json"))["version"])')"
ENV_SUFFIX="$([[ "$ENV" == "pro" ]] && echo "" || echo "-$ENV")"
DEFAULT_TAG="v${VERSION}${ENV_SUFFIX}"
TAG="${ARGS[0]:-$DEFAULT_TAG}"

die() { echo "ERROR: $*" >&2; exit 1; }
command -v gh >/dev/null 2>&1 || die "需要安装 GitHub CLI（gh）并先 gh auth login"
gh release view "$TAG" >/dev/null 2>&1 || die "Release $TAG 不存在"

echo "==> 回滚重发：Release=$TAG  平台=$PLATFORM  目标=$TARGET  环境=$ENV"
if [[ "$DRY_RUN" == "1" ]]; then
  echo "  [dry-run] gh release download $TAG --dir build/rollback --clobber"
  echo "  [dry-run] 复制产物到 build 目录后 DEPLOY_SKIP_BUILD=1 bash scripts/deploy.sh $PLATFORM $TARGET $ENV"
  exit 0
fi
if [[ "$YES" != "1" ]]; then
  ans=""
  read -r -p "确认回滚重发？输入 yes 继续: " ans
  [[ "$ans" == "yes" ]] || { echo "已取消"; exit 0; }
fi

DOWNLOAD_DIR="$ROOT/build/rollback/$TAG"
rm -rf "$DOWNLOAD_DIR" && mkdir -p "$DOWNLOAD_DIR"
echo "==> [1/3] 下载 Release $TAG 的产物"
gh release download "$TAG" --dir "$DOWNLOAD_DIR" --clobber

echo "==> [2/3] 复制产物到 build 目录（按当前环境命名）"
copy_artifact() {
  local ext="$1" dst="$2"
  local src
  src="$(find "$DOWNLOAD_DIR" -maxdepth 1 -name "*.$ext" -print -quit 2>/dev/null || true)"
  [[ -n "$src" ]] || { echo "  警告：Release 中没有 .$ext 产物，跳过" >&2; return 0; }
  mkdir -p "$(dirname "$dst")"
  cp "$src" "$dst"
  echo "  $dst <- $(basename "$src")"
}
case "$PLATFORM" in
  ios) copy_artifact ipa "$ROOT/build/ios/export/xiaoxiongApp-$VERSION$ENV_SUFFIX.ipa" ;;
  android) copy_artifact apk "$ROOT/build/android/xiaoxiongApp-$VERSION$ENV_SUFFIX.apk"
           copy_artifact aab "$ROOT/build/android/xiaoxiongApp-$VERSION$ENV_SUFFIX.aab" ;;
  all)
    copy_artifact ipa "$ROOT/build/ios/export/xiaoxiongApp-$VERSION$ENV_SUFFIX.ipa"
    copy_artifact apk "$ROOT/build/android/xiaoxiongApp-$VERSION$ENV_SUFFIX.apk"
    copy_artifact aab "$ROOT/build/android/xiaoxiongApp-$VERSION$ENV_SUFFIX.aab" ;;
esac

echo "==> [3/3] 复用产物重新发布（DEPLOY_SKIP_BUILD=1）"
DEPLOY_SKIP_BUILD=1 bash scripts/deploy.sh "$PLATFORM" "$TARGET" "$ENV"
