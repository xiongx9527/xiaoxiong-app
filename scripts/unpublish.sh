#!/usr/bin/env bash
# 撤销发布（高风险操作，默认要求确认；--dry-run 只预览不执行）
# 用法：bash scripts/unpublish.sh [github|appstore|market] [tag] [--dry-run] [--yes]
#   github   : 删 GitHub Release + 本地/远端 git tag（完全自动化）
#   appstore : App Store Connect 无公开下架 API；本脚本给出指引，支持 ASC_UNPUBLISH_URL 自定义接口
#   market   : 支持各市场 UNPUBLISH_URL 自定义接口；未配置则给出指引
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

TARGET="github"
DRY_RUN=0
YES=0
ARGS=()
for arg in "$@"; do
  case "$arg" in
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
confirm() {
  [[ "$YES" == "1" ]] && return 0
  [[ "$DRY_RUN" == "1" ]] && return 0
  local ans=""
  read -r -p "确认撤销 $TARGET [$TAG]？输入 yes 继续: " ans
  [[ "$ans" == "yes" ]] || { echo "已取消"; exit 0; }
}

run() {
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "  [dry-run] $*"
  else
    "$@"
  fi
}

unpublish_github() {
  command -v gh >/dev/null 2>&1 || die "需要安装 GitHub CLI（gh）并先 gh auth login"
  echo "==> 撤销 GitHub Release：$TAG"

  local release_exists=0 local_tag=0 remote_tag=0
  gh release view "$TAG" >/dev/null 2>&1 && release_exists=1
  git rev-parse -q --verify "refs/tags/$TAG" >/dev/null && local_tag=1
  git ls-remote --exit-code --tags origin "refs/tags/$TAG" >/dev/null 2>&1 && remote_tag=1
  echo "    Release=$release_exists  本地tag=$local_tag  远端tag=$remote_tag"

  if [[ "$release_exists$local_tag$remote_tag" == "000" ]]; then
    echo "    没有可撤销的内容，跳过"
    return 0
  fi
  confirm
  [[ "$release_exists" == "1" ]] && run gh release delete "$TAG" --yes
  [[ "$local_tag" == "1" ]] && run git tag -d "$TAG"
  [[ "$remote_tag" == "1" ]] && run git push --delete origin "$TAG"
  echo "    已撤销 $TAG"
}

unpublish_appstore() {
  echo "==> 撤销 App Store 发布：$TAG"
  echo "    App Store Connect 不提供公开的自动下架 API，脚本不会假装下架。"
  if [[ -n "${ASC_UNPUBLISH_URL:-}" ]]; then
    echo "    -> 调用自定义下架接口"
    confirm
    run curl -fsS -X POST \
      -H "Authorization: Bearer ${ASC_TOKEN:-}" \
      -H "Content-Type: application/json" \
      -d "{\"tag\":\"$TAG\",\"appId\":\"${ASC_APP_ID:-}\"}" \
      "$ASC_UNPUBLISH_URL"
  else
    echo "    未配置 ASC_UNPUBLISH_URL，需手动下架："
    echo "      1) 登录 App Store Connect，进入对应 App"
    echo "      2) TestFlight / App 信息页将版本从销售中移除（Remove from Sale）"
    echo "      3) 如需彻底下架，在 App 信息页将 App 状态改为不可用"
    echo "    如需自动下架，请配置 ASC_UNPUBLISH_URL（及可选 ASC_TOKEN / ASC_APP_ID）指向你们的后台接口。"
  fi
}

unpublish_market() {
  echo "==> 撤销应用市场发布：$TAG"
  local markets="${ANDROID_MARKET:-google-play}"
  local IFS=','
  for market in $markets; do
    market="$(echo "$market" | xargs)"
    [[ -n "$market" ]] || continue
    local upper url token
    upper="$(echo "$market" | tr '[:lower:]-' '[:upper:]_')"
    local UNPUBLISH_VAR="ANDROID_MARKET_${upper}_UNPUBLISH_URL"
    local TOKEN_VAR="ANDROID_MARKET_${upper}_TOKEN"
    url="${!UNPUBLISH_VAR:-${ANDROID_MARKET_UNPUBLISH_URL:-}}"
    token="${!TOKEN_VAR:-${ANDROID_MARKET_TOKEN:-}}"
    if [[ -n "$url" ]]; then
      echo "    [$market] -> 调用自定义下架接口"
      confirm
      run curl -fsS -X POST \
        -H "Authorization: Bearer $token" \
        -H "Content-Type: application/json" \
        -d "{\"tag\":\"$TAG\",\"package\":\"${APP_ID:-}\"}" \
        "$url"
    else
      echo "    [$market] 未配置 ANDROID_MARKET_${upper}_UNPUBLISH_URL，需到对应市场后台下架"
      if [[ "$market" == "google-play" && -n "${GOOGLE_PLAY_JSON_KEY:-}" ]]; then
        echo "       Google Play 可通过 Developer API edits.tracks.update 清空 track 实现下架（本脚本未自动执行）"
      fi
    fi
  done
}

case "$TARGET" in
  github) unpublish_github ;;
  appstore) unpublish_appstore ;;
  market) unpublish_market ;;
esac

[[ "$DRY_RUN" == "1" ]] && echo "（dry-run，未执行任何真实撤销）"
