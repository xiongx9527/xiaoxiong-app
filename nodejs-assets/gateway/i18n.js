/**
 * 网关侧轻量 i18n（Node.js 进程内，与 RN 侧 core/i18n 对齐）。
 * 文案不在代码里硬编码；locale 由 RN 通过 app.locale 消息注入。
 */

'use strict';

const DICT = {
  'zh-CN': {
    'ai.unknownType': '未知消息类型: {type}',
    'ai.fallback': '我收到：{text}（Node.js 网关，可在此接入 LLM/工具/Skill）',
    'ai.systemPrompt': '你是小熊语音助手，回答简洁、口语化。遇到统计/报表等场景按技能指引调用工具。',
    'ai.skillGuide': '【可用技能指引·来自服务端动态配置】遇到对应场景时严格按指引调用工具，不要凭记忆回答。',
    'ai.replyReady': 'gateway ready',
    'orm.missingPath': '[orm] 缺少 dbPath（需 RN 注入 Documents/Files 下的绝对路径）',
    'orm.notInit': '[orm] 未初始化，请先 init(dbPath)',
    'tool.timeout': '工具 {name} 调用超时',
    'tool.notFound': '未找到工具: {name}',
    'skill.time': '查询当前时间',
    'skill.weather': '查询天气（经 RN 工具桥接）',
    'skill.timeMatch': '几点|现在.*时间|今天.*号|星期几|what time|current time',
    'skill.weatherMatch': '天气|气温|weather',
    'mcp.noUrl': 'MCP 未配置地址',
    'mcp.sdkMissing': 'AgentScope MCP SDK 不可用',
    'mcp.callFailed': 'MCP 工具调用失败',
    'kws.missing': 'KWS 模块不可用（sherpa-onnx 未就绪）',
    'kws.initFailed': 'KWS 初始化失败',
    'asr.missing': 'ASR 模块不可用（sherpa-onnx 未就绪）',
    'asr.failed': 'ASR 请求失败',
    'api.noUrl': '远程 API 未配置地址',
    'api.asrFailed': '远程 ASR 请求失败',
    'api.ttsFailed': '远程 TTS 请求失败',
  },
  'en-US': {
    'ai.unknownType': 'Unknown message type: {type}',
    'ai.fallback': 'I heard: {text} (Node.js gateway; plug in LLM/tools/skills here)',
    'ai.systemPrompt': 'You are Xiaoxiong, a concise conversational voice assistant. Follow the skill guidance to call tools for data/report questions.',
    'ai.skillGuide': '[Available skills · server-configured] When a matching scenario arises, strictly follow the guide to call tools; do not answer from memory.',
    'ai.replyReady': 'gateway ready',
    'orm.missingPath': '[orm] dbPath is required (RN must inject an absolute Documents/Files path)',
    'orm.notInit': '[orm] Not initialized; call init(dbPath) first',
    'tool.timeout': 'Tool {name} timed out',
    'tool.notFound': 'Tool not found: {name}',
    'skill.time': 'Query current time',
    'skill.weather': 'Query weather (via RN tool bridge)',
    'skill.timeMatch': 'what time|current time|weekday|几点|现在.*时间|今天.*号|星期几',
    'skill.weatherMatch': 'weather|temperature|天气|气温',
    'mcp.noUrl': 'MCP url is not configured',
    'mcp.sdkMissing': 'AgentScope MCP SDK unavailable',
    'mcp.callFailed': 'MCP tool call failed',
    'kws.missing': 'KWS unavailable (sherpa-onnx not ready)',
    'kws.initFailed': 'KWS initialization failed',
    'asr.missing': 'ASR unavailable (sherpa-onnx not ready)',
    'asr.failed': 'ASR request failed',
    'api.noUrl': 'Remote API url is not configured',
    'api.asrFailed': 'Remote ASR request failed',
    'api.ttsFailed': 'Remote TTS request failed',
  },
};

let current = 'zh-CN';

function setLocale(l) { if (DICT[l]) current = l; }
function getLocale() { return current; }

function t(key, params) {
  let s = DICT[current]?.[key] ?? DICT['zh-CN'][key] ?? key;
  if (params) for (const [k, v] of Object.entries(params)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}

module.exports = { setLocale, getLocale, t };
