#!/usr/bin/env bash
# 重新生成 App 的本地安抚提示音 mp3（开发时工具，非运行时依赖）。
# 文案 → mp3 统一走 model-proxy 的 OpenAI 兼容 TTS 接口（/voice/v1/audio/speech）。
# 提供商 / base_url / api_key / 模型 / 音色 这 5 个参数从同目录的 .env 读取。
#
# 用法（任意目录均可）：
#   audio-tool/generate-cues.sh                      # 生成全部（中英各 6）
#   audio-tool/generate-cues.sh soothe_asr_failed    # 只生成该提示音的中英两版

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ ! -f "${SCRIPT_DIR}/.env" ]; then
  echo "错误：缺少 ${SCRIPT_DIR}/.env，请从 .env.example 复制一份。" >&2
  exit 1
fi
set -a
. "${SCRIPT_DIR}/.env"
set +a

: "${TTS_PROVIDER:?请在 .env 设置 TTS_PROVIDER}"
: "${VOICE_BASE_URL:?请在 .env 设置 VOICE_BASE_URL}"
: "${TTS_MODEL:?请在 .env 设置 TTS_MODEL}"
: "${TTS_VOICE:?请在 .env 设置 TTS_VOICE}"

SPEECH_URL="${VOICE_BASE_URL%/}/v1/audio/speech"
OUT_DIR="${SCRIPT_DIR}/../assets/sounds"
mkdir -p "$OUT_DIR"

AUTH_ARGS=()
if [ -n "${TTS_API_KEY:-}" ]; then
  AUTH_ARGS=(-H "Authorization: Bearer ${TTS_API_KEY}")
fi

# name|语言|文案（与 src/core/i18n 的 soothe.* 对应）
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
  echo "错误：连不上语音服务（${VOICE_BASE_URL}），请先启动 model-proxy（voice.sh start voice）。" >&2
  exit 1
fi

generate_one() {
  local name="$1" lang="$2" text="$3"
  local out="${OUT_DIR}/${name}_${lang}.mp3" tmp="${OUT_DIR}/.${name}_${lang}.mp3.tmp"
  local payload
  payload=$(printf '{"input":"%s","provider":"%s","model":"%s","voice":"%s","response_format":"mp3"}' \
    "$text" "$TTS_PROVIDER" "$TTS_MODEL" "$TTS_VOICE")
  if ! curl -fsS -m 60 -X POST "$SPEECH_URL" \
      -H 'Content-Type: application/json' ${AUTH_ARGS[@]+"${AUTH_ARGS[@]}"} \
      -d "$payload" -o "$tmp"; then
    echo "失败：${name}_${lang}（语音服务合成出错）" >&2
    rm -f "$tmp"
    return 1
  fi
  mv "$tmp" "$out"
  echo "生成 $(basename "$out")：$text"
}

if [ "$#" -gt 0 ]; then
  for want in "$@"; do
    found=0
    for cue in "${CUES[@]}"; do
      rest="${cue#*|}"
      lang="${rest%%|*}"
      name="${cue%%|*}"
      if [ "$name" = "$want" ]; then
        generate_one "$name" "$lang" "${rest#*|}"
        found=1
      fi
    done
    [ "$found" -eq 1 ] || { echo "未知的提示音：$want" >&2; exit 1; }
  done
else
  for cue in "${CUES[@]}"; do
    name="${cue%%|*}"
    rest="${cue#*|}"
    generate_one "$name" "${rest%%|*}" "${rest#*|}"
  done
fi

echo "完成。输出目录：${OUT_DIR}"
