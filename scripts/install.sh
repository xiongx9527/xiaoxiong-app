#!/usr/bin/env bash
# 统一安装入口：bash scripts/install.sh [ios|android|all] [iOS设备UDID] [--build]
# --build / -b（或 INSTALL_BUILD=1）：先构建再安装，一步到位；不传则只装已有产物
# 支持 USB 与 Wi-Fi / 网络设备：
#   iOS    : IOS_DEVICE_UDID（USB 或已配对的网络设备标识）、IOS_DEVICE_NAME（按名称匹配）
#   Android: ANDROID_SERIAL（可为 IP:5555）、ANDROID_DEVICE_IP、INSTALL_WIRELESS=1（自动 tcpip）
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# 解析参数：--build/-b 表示先构建；其余位置参数依次为 平台、iOS 设备 UDID
BUILD="${INSTALL_BUILD:-0}"
ARGS=()
for arg in "$@"; do
  case "$arg" in
    --build|-b) BUILD=1 ;;
    *) ARGS+=("$arg") ;;
  esac
done
PLATFORM="${ARGS[0]:-all}"
IOS_UDID="${ARGS[1]:-${IOS_DEVICE_UDID:-}}"
IOS_NAME="${IOS_DEVICE_NAME:-}"
WIRELESS="${INSTALL_WIRELESS:-0}"
INSTALL_ENV="${APP_ENV:-dev}"
INSTALL_VER="$(python3 -c 'import json;print(json.load(open("app.config.json"))["version"])')"
INSTALL_SFX="$([[ "$INSTALL_ENV" == "pro" ]] && echo "" || echo "-$INSTALL_ENV")"

# 需要先构建时，用与安装一致的环境构建（默认 dev），保证产物文件名对得上
if [[ "$BUILD" == "1" ]]; then
  case "$PLATFORM" in ios|android|all) ;; *) echo "用法：$0 [ios|android|all] [iOS设备UDID] [--build]" >&2; exit 2 ;; esac
  echo "==> 先构建（${PLATFORM}，环境=${INSTALL_ENV}）"
  APP_ENV="$INSTALL_ENV" bash scripts/build.sh "$PLATFORM"
fi

detect_ios_device() {
  xcrun xcdevice list 2>/dev/null | python3 -c '
import json, sys, os
name = os.environ.get("IOS_DEVICE_NAME", "")
try:
    data = json.load(sys.stdin)
except Exception:
    sys.exit(0)
for d in data:
    if d.get("simulator"):
        continue
    if name and name not in d.get("name", ""):
        continue
    ident = d.get("identifier", "")
    if ident:
        print(ident)
        break
' 2>/dev/null || true
}

install_ios() {
  local ipa="${IPA_PATH:-$ROOT/build/ios/export/xiaoxiongApp-$INSTALL_VER$INSTALL_SFX.ipa}"
  if [[ ! -f "$ipa" ]]; then
    ipa="$(find "$ROOT/build/ios/export" -maxdepth 1 -name 'xiaoxiongApp-*.ipa' -print -quit 2>/dev/null || true)"
  fi
  if [[ ! -f "$ipa" ]]; then
    echo "缺少 IPA，请先执行：bash scripts/build.sh ios" >&2
    return 1
  fi
  if [[ -z "$IOS_UDID" && -n "$IOS_NAME" ]]; then
    IOS_UDID="$(IOS_DEVICE_NAME="$IOS_NAME" detect_ios_device)"
  fi
  if [[ -z "$IOS_UDID" ]]; then
    IOS_UDID="$(detect_ios_device)"
  fi
  if [[ -z "$IOS_UDID" ]]; then
    echo "未检测到 iOS 设备。可设置 IOS_DEVICE_UDID（USB 或已配对网络设备）或 IOS_DEVICE_NAME" >&2
    return 1
  fi
  echo "安装 IPA 到 ${IOS_UDID} (devicectl 同时支持 USB 与 Wi-Fi 设备)"
  if xcrun devicectl device install app --device "$IOS_UDID" "$ipa"; then
    return 0
  fi
  # devicectl 不认部分旧设备的 UDID（报 "The specified device was not found"），
  # 回退到 ios-deploy（实测可装旧 iPad）。
  echo "devicectl 安装失败，回退到 ios-deploy" >&2
  if ! command -v ios-deploy >/dev/null 2>&1; then
    echo "未找到 ios-deploy，请先安装：npm i -g ios-deploy" >&2
    return 1
  fi
  ios-deploy --bundle "$ipa" --id "$IOS_UDID"
}

enable_android_wireless() {
  if ! command -v adb >/dev/null 2>&1; then
    echo "未找到 adb，请安装 Android Platform Tools" >&2
    return 1
  fi
  local ip="${ANDROID_DEVICE_IP:-}"
  if [[ -z "$ip" ]]; then
    ip="$(adb shell ip -f inet addr show wlan0 2>/dev/null | awk '/inet /{print $2}' | cut -d/ -f1 | head -1)"
  fi
  if [[ -z "$ip" ]]; then
    echo "无法获取 Android 设备 Wi-Fi IP，请设置 ANDROID_DEVICE_IP" >&2
    return 1
  fi
  echo "切换设备到 TCP/IP 模式：$ip:5555"
  adb tcpip 5555 >/dev/null
  adb connect "$ip:5555" >/dev/null 2>&1 || true
  ANDROID_SERIAL="$ip:5555"
}

install_android() {
  local apk="${APK_PATH:-$ROOT/build/android/xiaoxiongApp-$INSTALL_VER$INSTALL_SFX.apk}"
  if [[ ! -f "$apk" ]]; then
    apk="$(find "$ROOT/build/android" -maxdepth 1 -name 'xiaoxiongApp-*.apk' -print -quit 2>/dev/null || true)"
  fi
  if [[ ! -f "$apk" ]]; then
    echo "缺少 APK，请先执行：bash scripts/build.sh android" >&2
    return 1
  fi
  if ! command -v adb >/dev/null 2>&1; then
    echo "未找到 adb，请安装 Android Platform Tools" >&2
    return 1
  fi
  if [[ "$WIRELESS" == "1" || -n "${ANDROID_DEVICE_IP:-}" ]]; then
    enable_android_wireless
  fi

  local serial="${ANDROID_SERIAL:-}"
  if [[ -n "$serial" && "$serial" == *:* && "$WIRELESS" != "1" ]]; then
    adb connect "$serial" >/dev/null 2>&1 || true
  fi
  echo "安装 APK 到 Android 设备${serial:-（默认设备）}"
  # 不用空数组展开：macOS 自带 bash 3.2 在 set -u 下会把 "${arr[@]}" 当作未绑定变量
  if [[ -n "$serial" ]]; then
    adb -s "$serial" install -r "$apk"
  else
    adb install -r "$apk"
  fi
}

case "$PLATFORM" in
  ios) install_ios ;;
  android) install_android ;;
  all)
    install_ios
    install_android
    ;;
  *)
    echo "用法：$0 [ios|android|all] [iOS设备UDID]" >&2
    exit 2
    ;;
esac
