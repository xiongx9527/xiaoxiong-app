#!/usr/bin/env bash
# 用本机已有的 sherpa-onnx xcframework 替换 RN 包缺失的 13 个静态库。
# 仅用于网络无法下载 GitHub release 产物时的本地构建。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PODSPEC="$ROOT/node_modules/@siteed/sherpa-onnx.rn/sherpa-onnx-rn.podspec"
FRAMEWORK="${SHERPA_XCFRAMEWORK_PATH:-$ROOT/build/ios/vendor/sherpa-onnx.xcframework}"
if [[ ! -d "$FRAMEWORK" ]]; then
  SHERPA_ZIP="${SHERPA_XCFRAMEWORK_ZIP:-}"
  if [[ -z "$SHERPA_ZIP" && -n "${APP_PRODUCT_ROOT:-}" ]]; then
    SHERPA_ZIP="$APP_PRODUCT_ROOT/xiaoxiong-app/native/kws/vendor/sherpa-onnx-v2.0.2-ios-static.xcframework.zip"
  fi
  [[ -n "$SHERPA_ZIP" && -f "$SHERPA_ZIP" ]] || {
    echo "找不到 sherpa 框架压缩包。请设置 SHERPA_XCFRAMEWORK_ZIP 指向 sherpa-onnx-v2.0.2-ios-static.xcframework.zip" >&2
    exit 1
  }
  mkdir -p "$ROOT/build/ios/vendor"
  unzip -oq "$SHERPA_ZIP" -d "$ROOT/build/ios/vendor"
fi

[[ -f "$PODSPEC" ]] || { echo "找不到 podspec：$PODSPEC" >&2; exit 1; }
[[ -d "$FRAMEWORK" ]] || { echo "找不到 xcframework：$FRAMEWORK" >&2; exit 1; }

if grep -q "LOCAL_SHERPA_XCFRAMEWORK" "$PODSPEC"; then
  echo "sherpa podspec 已打过本地补丁"
  exit 0
fi

mkdir -p "$ROOT/build/ios/config-backups"
cp "$PODSPEC" "$ROOT/build/ios/config-backups/sherpa-onnx-rn.podspec.orig"

cat > "$PODSPEC" <<'RUBY'
# LOCAL_SHERPA_XCFRAMEWORK - 本地构建补丁，由 scripts/patch-sherpa-local.sh 生成
require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "sherpa-onnx-rn"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = package["homepage"]
  s.license      = package["license"]
  s.authors      = package["author"]
  s.platforms    = { :ios => "15.1" }
  s.source       = { :git => "https://github.com/deeeed/audiolab.git", :tag => "#{s.version}" }

  s.source_files = [
    "ios/*.{h,m,mm,swift}",
    "ios/bridge/*.{h,m,mm,swift}",
    "ios/native/*.{h,m,mm,swift}",
    "ios/handlers/*.{h,m,mm,swift}",
    "ios/utils/*.{h,m,mm,swift}"
  ]

  s.vendored_frameworks = "__FRAMEWORK__"
  s.preserve_paths = ["__FRAMEWORK__", "prebuilt/include/**"]

  s.dependency "React-Core"
  s.dependency "React-Codegen"
  s.dependency "RCT-Folly"
  s.dependency "RCTRequired"
  s.dependency "RCTTypeSafety"
  s.dependency "ReactCommon/turbomodule/core"

  s.frameworks = "Foundation", "CoreML", "Accelerate", "CoreVideo"
  s.libraries = ["c++", "bz2"]

  s.xcconfig = {
    "HEADER_SEARCH_PATHS" => "\"$(PODS_TARGET_SRCROOT)/prebuilt/include\" \"$(PODS_TARGET_SRCROOT)/ios/codegen\" \"$(PODS_ROOT)/Headers/Public/React-NativeModulesApple\"",
    "SWIFT_INCLUDE_PATHS" => "\"$(PODS_TARGET_SRCROOT)/prebuilt/include\""
  }

  s.pod_target_xcconfig = {
    "CLANG_CXX_LANGUAGE_STANDARD" => "c++17",
    "OTHER_LDFLAGS" => "-framework CoreML -framework Accelerate -framework CoreVideo",
    "DEFINES_MODULE" => "YES",
    "SWIFT_OBJC_BRIDGING_HEADER" => "",
    "SWIFT_INSTALL_OBJC_HEADER" => "YES",
    "SWIFT_OBJC_INTERFACE_HEADER_NAME" => "sherpa-onnx-rn-Swift.h",
    "APPLICATION_EXTENSION_API_ONLY" => "NO",
    "CLANG_ENABLE_MODULES" => "YES",
    "OTHER_SWIFT_FLAGS" => "-Xcc -fmodule-map-file=$(PODS_TARGET_SRCROOT)/prebuilt/include/module.modulemap"
  }
end
RUBY

LOCAL_FRAMEWORK_DIR="$(dirname "$PODSPEC")/prebuilt/ios"
mkdir -p "$LOCAL_FRAMEWORK_DIR"
ln -sfn "$FRAMEWORK" "$LOCAL_FRAMEWORK_DIR/SherpaOnnxC.xcframework"
sed -i.bak 's|__FRAMEWORK__|prebuilt/ios/SherpaOnnxC.xcframework|g' "$PODSPEC" && rm -f "$PODSPEC.bak"

echo "已打补丁：$PODSPEC"
echo "使用框架：$FRAMEWORK"
