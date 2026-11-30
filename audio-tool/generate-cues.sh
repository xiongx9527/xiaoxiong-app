#!/usr/bin/env bash
# 重新生成 App 的本地安抚提示音 mp3（开发时工具，非运行时依赖）。
# 文案 → mp3 走 model-proxy 的 OpenAI 兼容 TTS 接口（/voice/v1/audio/speech）。
# 参数从同目录 .env 读取；生成结果输出到 ../assets/sounds/，App 打包离线可播。
#
# 用法：audio-tool/generate-cues.sh [name...]   # 不传则生成全部

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ ! -f "${SCRIPT_DIR}/.env" ]; then
  echo "错误：缺少 ${SCRIPT_DIR}/.env，请从 .env.example 复制。" >&2
  exit 1
fi
set -a; . "${SCRIPT_DIR}/.env"; set +a
: "${TTS_PROVIDER:?}"; : "${VOICE_BASE_URL:?}"; : "${TTS_MODEL:?}"; : "${TTS_VOICE:?}"

SPEECH_URL="${VOICE_BASE_URL%/}/v1/audio/speech"
OUT_DIR="${SCRIPT_DIR}/../assets/sounds"
mkdir -p "$OUT_DIR"

AUTH_ARGS=()
if [ -n "${TTS_API_KEY:-}" ]; then AUTH_ARGS=(-H "Authorization: Bearer ${TTS_API_KEY}"); fi

# 文件名|语言|文案（与 src/core/i18n 的 soothe.* 对应）
CUES=(
  "soothe_asr_failed|zh|抱歉，我没听清楚，请再说一遍。"
  "soothe_asr_failed|en|Sorry, I did not catch that. Could you say it again?"
  "soothe_llm_failed|zh|抱歉，我这边暂时想不出来，请稍后再试。"
  "soothe_llm_failed|en|Sorry, I am having trouble thinking right now. Please try again shortly."
  "soothe_tts_failed|zh|抱歉，播报出了点问题。"
  "soothe_tts_failed|en|Sorry, playback had an issue."
  "soothe_slow_llm|zh|让我想想。"
  "soothe_slow_llm|en|Let me think."
  "soothe_slow_asr|zh|正在识别中，请稍等。"
  "soothe_slow_asr|en|Recognizing, please hold on."
  "soothe_slow_tts|zh|马上说给你听。"
  "soothe_slow_tts|en|One moment."
)

if ! curl -fsS -m 5 "${VOICE_BASE_URL%/voice}/health" >/dev/null 2>&1 \
   && ! curl -fsS -m 5 "${VOICE_BASE_URL%/}/health" >/dev/null 2>&1; then
  echo "错误：连不上语音服务（${VOICE_BASE_URL}）。" >&2
  exit 1
fi

gen() {
  local name="$1" lang="$2" text="$3"
  local out="${OUT_DIR}/${name}_${lang}.mp3" tmp="${out}.tmp"
  local payload
  payload=$(printf '{"input":"%s","provider":"%s","model":"%s","voice":"%s","response_format":"mp3"}' \
    "$text" "$TTS_PROVIDER" "$TTS_MODEL" "$TTS_VOICE")
  if curl -fsS -m 60 -X POST "$SPEECH_URL" -H 'Content-Type: application/json' \
      ${AUTH_ARGS[@]+"${AUTH_ARGS[@]}"} -d "$payload" -o "$tmp"; then
    mv "$tmp" "$out"; echo "已生成 $out"
  else
    echo "失败：$name ($lang)" >&2; rm -f "$tmp"; return 1
  fi
}

FILTER=("$@")
for cue in "${CUES[@]}"; do
  IFS='|' read -r name lang text <<< "$cue"
  if [ ${#FILTER[@]} -gt 0 ] && ! [[ " ${FILTER[*]} " == *" $name "* ]]; then continue; fi
  gen "$name" "$lang" "$text" || true
done
