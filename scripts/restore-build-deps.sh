#!/bin/bash
# 重装 node_modules / 清理 Pods 后，从项目内 build-deps/ 恢复关键打包依赖，免重新下载。
set -e
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

DEPS="$ROOT/build-deps"
echo "==> [1/4] 恢复 sherpa-onnx 官方库到 node_modules"
SHERPA_ZIP="$DEPS/sherpa/sherpa-onnx-binaries-2.0.2.zip"
[[ -f "$SHERPA_ZIP" ]] || { echo "缺少 $SHERPA_ZIP" >&2; exit 1; }
PKG="$ROOT/node_modules/@siteed/sherpa-onnx.rn"
[[ -d "$PKG" ]] || { echo "缺少 $PKG，请先 npm install" >&2; exit 1; }
rm -rf "$PKG/prebuilt"
unzip -oq "$SHERPA_ZIP" -d "$PKG"
cp "$ROOT/build/ios/config-backups/sherpa-onnx-rn.podspec.orig" "$PKG/sherpa-onnx-rn.podspec"
echo "  sherpa 恢复完成"

echo "==> [2/4] 恢复 Hermes tarball 到 Pods 缓存"
ART="$ROOT/ios/Pods/hermes-engine-artifacts"
mkdir -p "$ART"
cp "$DEPS/hermes/hermes-ios-260318099.0.5-release.tar.gz" "$ART/"
cp "$DEPS/hermes/hermes-ios-260318099.0.5-debug.tar.gz" "$ART/"
echo "  Hermes 恢复完成"

echo "==> [3/4] pod install（源码构建，避开网络）"
HERMES_ENGINE_TARBALL_PATH="$ART/hermes-ios-260318099.0.5-release.tar.gz" \
  RCT_USE_RN_DEP=0 RCT_USE_PREBUILT_RNCORE=0 \
  bundle exec pod install --project-directory="$ROOT/ios"

echo "==> [4/4] 同步配置"
bash scripts/sync_app_config.sh

echo "全部恢复完成。可以执行 build："
echo "  EXPORT_METHOD=development SKIP_POD_INSTALL=1 bash scripts/build-ios-ipa.sh"
