#!/usr/bin/env bash
# 一键换品牌素材：替换源图后重生成 iOS / Android 全部图标与启动页资源
# 用法：bash scripts/replace-branding.sh <新图标.png> [新启动页logo.png]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

[[ -n "${1:-}" ]] || { echo "用法：$0 <新图标.png> [新启动页logo.png]" >&2; exit 2; }
ICON_SRC="$1"
SPLASH_SRC="${2:-}"
[[ -f "$ICON_SRC" ]] || { echo "找不到图标源图：$ICON_SRC" >&2; exit 1; }
[[ -z "$SPLASH_SRC" || -f "$SPLASH_SRC" ]] || { echo "找不到启动页源图：$SPLASH_SRC" >&2; exit 1; }

# 目标路径从统一配置读取，不写死
ICON_DST="$(python3 -c 'import json;print(json.load(open("app.config.json"))["branding"]["icon"])')"
SPLASH_DST="$(python3 -c 'import json;print(json.load(open("app.config.json"))["branding"]["splashLogo"])')"

echo "==> 替换源图"
mkdir -p "$(dirname "$ICON_DST")" "$(dirname "$SPLASH_DST")"
cp "$ICON_SRC" "$ICON_DST"
echo "  图标：$ICON_SRC -> $ICON_DST"
if [[ -n "$SPLASH_SRC" ]]; then
  cp "$SPLASH_SRC" "$SPLASH_DST"
  echo "  启动页：$SPLASH_SRC -> $SPLASH_DST"
fi

echo "==> 重生成两端图标与启动页"
bash scripts/sync_app_config.sh
echo "完成。可用 npm run config:check 校验。"
