#!/usr/bin/env bash
# Xcode 26 / Swift 6 严格并发兼容补丁：expo-modules-jsi 在 JavaScriptActor.assumeIsolated
# 闭包里直接传裸指针 slot，Swift 6 报 "sending 'slot' risks causing data races"，
# 导致 ExpoModulesJSI xcframework 构建失败 → iOS archive 失败。
# 把裸指针包进 @unchecked Sendable 结构体即可，语义不变（同步、同线程执行）。
# 幂等：重复执行不会重复修改；文件缺失（版本升级）时跳过。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
F="$ROOT/node_modules/expo-modules-jsi/apple/Sources/ExpoModulesJSI/Runtime/Values/JavaScriptObject.swift"

if [[ ! -f "$F" ]]; then
  echo "[patch-expo-jsi] 文件不存在，跳过：$F"
  exit 0
fi
if grep -q "_SendableSlot" "$F"; then
  echo "[patch-expo-jsi] 已打过补丁，跳过"
  exit 0
fi

python3 - "$F" <<'PY'
import sys
p = sys.argv[1]
s = open(p, encoding='utf-8').read()
old = """    try runtime._withUnsafeGuaranteedRef { runtime in
      try JavaScriptActor.assumeIsolated {
        try encode(JavaScriptValue.Slot(slot), runtime)
      }
    }"""
new = """    // Xcode 26 / Swift 6 strict-concurrency: wrap the raw pointer in an
    // @unchecked Sendable box so crossing into the actor-isolated closure
    // does not trigger "sending 'slot' risks causing data races".
    struct _SendableSlot: @unchecked Sendable { let ptr: UnsafeMutablePointer<facebook.jsi.Value> }
    let boxedSlot = _SendableSlot(ptr: slot)
    try runtime._withUnsafeGuaranteedRef { runtime in
      try JavaScriptActor.assumeIsolated {
        try encode(JavaScriptValue.Slot(boxedSlot.ptr), runtime)
      }
    }"""
if old not in s:
    print('[patch-expo-jsi] 未找到目标代码片段（版本可能已变化），跳过')
    sys.exit(0)
open(p, 'w', encoding='utf-8').write(s.replace(old, new, 1))
print('[patch-expo-jsi] 补丁已应用')
PY
