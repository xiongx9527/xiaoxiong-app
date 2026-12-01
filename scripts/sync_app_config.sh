#!/usr/bin/env bash
# 统一配置同步入口：bash scripts/sync_app_config.sh [--check]
# 具体逻辑在 sync_app_config.py（Pillow 处理图片，需 python3）
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PYTHON_BIN="${PYTHON_BIN:-python3}"
if ! "$PYTHON_BIN" -c 'import PIL' >/dev/null 2>&1; then
  echo "缺少 Pillow，请执行：$PYTHON_BIN -m pip install pillow" >&2
  exit 1
fi

exec "$PYTHON_BIN" scripts/sync_app_config.py "$@"
