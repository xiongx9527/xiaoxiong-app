#!/usr/bin/env bash
# Android 快速构建：重打 JS bundle -> Hermes 字节码 -> 替换 APK 内 bundle 与同名资源 -> 重新签名。
# 跳过 Gradle，前提：已完整构建过一次（有 build/android/xiaoxiongApp-<版本>[-环境].apk）。
# 限制：release 包启用了资源缩减，图片被混淆，新增/修改图片资源无法按名替换，请走 full 构建；
#       音频资源按 assets/sounds/ 下同名文件替换。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

APP_ENV="${APP_ENV:-dev}"
APP_VERSION="$(APP_ENV="$APP_ENV" python3 -c 'import json;print(json.load(open("app.config.json"))["version"])')"
ENV_SUFFIX="$([[ "$APP_ENV" == "pro" ]] && echo "" || echo "-$APP_ENV")"
APK="$ROOT/build/android/xiaoxiongApp-$APP_VERSION$ENV_SUFFIX.apk"
if [[ ! -f "$APK" ]]; then
  echo "找不到已有 APK：$APK" >&2
  echo "请先完整构建一次：npm run build:android:apk（或 npm run build -- android full）" >&2
  exit 1
fi

# APP_ENV 来自 bundle 内 import 的 app.json；快构前按 APP_ENV 写回，
# 避免 iOS 快构留下的 pro 身份混进 dev/test 包（文件名 dev 但包内是 pro）。
python3 - "$APP_ENV" <<'PYEOF'
import json, sys
env = sys.argv[1]
c = json.load(open('app.config.json'))
d = json.load(open('app.json'))
d['env'] = env
d['displayName'] = c.get('environments', {}).get(env, {}).get('displayName') or c.get('displayName', d.get('displayName', ''))
open('app.json', 'w').write(json.dumps(d, ensure_ascii=False, indent=2) + '\n')
print("    app.json -> %s (%s)" % (env, d['displayName']))
PYEOF

echo "==> [1/4] 生成 JS bundle"
BUNDLE_DIR="$ROOT/build/android/fast-bundle"
rm -rf "$BUNDLE_DIR" && mkdir -p "$BUNDLE_DIR"
npx react-native bundle --platform android --dev false --entry-file index.js \
  --bundle-output "$BUNDLE_DIR/index.android.bundle" --assets-dest "$BUNDLE_DIR/assets" >/dev/null

echo "==> [2/4] 编译 Hermes 字节码（release 包的 bundle 是 Hermes，不能直接塞纯 JS）"
HERMESC="$ROOT/node_modules/hermes-compiler/hermesc/osx-bin/hermesc"
if [[ ! -x "$HERMESC" ]]; then
  HERMESC="$(find "$ROOT/node_modules/hermes-compiler/hermesc" -type f -name 'hermesc' -perm -u+x 2>/dev/null | head -1 || true)"
fi
[[ -n "$HERMESC" && -x "$HERMESC" ]] || { echo "找不到 hermesc，请确认 hermes-compiler 已安装" >&2; exit 1; }
"$HERMESC" -emit-binary -out "$BUNDLE_DIR/index.android.hbc" "$BUNDLE_DIR/index.android.bundle" >/dev/null 2>&1

echo "==> [3/4] 替换 APK 内 bundle 与同名音频资源"
python3 - "$APK" "$BUNDLE_DIR" <<'PYEOF'
import os, sys, zipfile
apk, bundle = sys.argv[1], sys.argv[2]
# bundle：用 Hermes 字节码替换
replace = {'assets/index.android.bundle': os.path.join(bundle, 'index.android.hbc')}
# 音频：assets-dest 的 raw/assets_sounds_X -> APK 内 assets/sounds/X（仅替换已存在的）
raw_dir = os.path.join(bundle, 'assets', 'raw')
if os.path.isdir(raw_dir):
    for f in os.listdir(raw_dir):
        if f.startswith('assets_sounds_'):
            target = 'assets/sounds/' + f[len('assets_sounds_'):]
            replace[target] = os.path.join(raw_dir, f)

src = zipfile.ZipFile(apk, 'r')
existing = set(src.namelist())
replace = {k: v for k, v in replace.items() if k in existing}
tmp = apk + '.tmp'
# 不指定 ZIP_DEFLATED：writestr(item, data) 会沿用原条目的 compress_type。
# mp3 在 release 包里是 STORED，react-native-sound 走 AssetManager.openFd()
# 只能读未压缩条目；重打包时压成 Deflate 会让 openFd 失败 → 提示音全部播不出来。
with zipfile.ZipFile(tmp, 'w') as out:
    for item in src.infolist():
        name = item.filename
        data = open(replace[name], 'rb').read() if name in replace else src.read(name)
        # 已被旧版快构压坏的 mp3 也要纠正回来：强制 STORED，保证 openFd 可读。
        if name.startswith('assets/sounds/') and name.endswith('.mp3'):
            item.compress_type = zipfile.ZIP_STORED
        out.writestr(item, data)
src.close()
os.replace(tmp, apk)
print("    替换 %d 项（bundle + 音频）；图片资源在 release 包中已混淆，修改图片请 full 构建" % len(replace))
PYEOF

echo "==> [4/4] 重新签名（与 release 构建使用相同 keystore）"
KS="${ANDROID_KEYSTORE:-$ROOT/android/app/debug.keystore}"
KS_PASS="${ANDROID_KEYSTORE_PASSWORD:-android}"
KEY_ALIAS="${ANDROID_KEY_ALIAS:-androiddebugkey}"
KEY_PASS="${ANDROID_KEY_PASSWORD:-android}"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
APKSIGNER=""
if [[ -n "$SDK" ]]; then
  APKSIGNER="$(find "$SDK/build-tools" -path '*/apksigner' -type f 2>/dev/null | sort | tail -1 || true)"
fi
if [[ -z "$APKSIGNER" ]]; then
  APKSIGNER="$(command -v apksigner || true)"
fi
if [[ -z "$APKSIGNER" ]]; then
  echo "找不到 apksigner，请设置 ANDROID_HOME 或把 apksigner 加入 PATH" >&2
  exit 1
fi
"$APKSIGNER" sign --ks "$KS" --ks-key-alias "$KEY_ALIAS" \
  --ks-pass "pass:$KS_PASS" --key-pass "pass:$KEY_PASS" "$APK"

echo "完成：$APK"
