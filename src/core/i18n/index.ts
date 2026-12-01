/**
 * 国际化：zh-CN / en-US。所有 UI 文案走 t(key, params)，禁止硬编码。
 * 偏好持久化到 storage，启动时恢复。
 */

import { storage } from '../storage';

export type Locale = 'zh-CN' | 'en-US';

const DICT: Record<Locale, Record<string, string>> = {
  'zh-CN': {
    'app.title': '小熊语音助手',
    'kws.keyword': '你好小熊',
    'ai.systemPrompt': '你是小熊语音助手，回答简洁、口语化。遇到统计/报表等问数场景按技能指引调用工具。',
    'ai.skillGuide': '【可用技能指引·来自服务端动态配置】下面是本助手可用的技能操作指引，遇到对应场景时严格按指引调用工具，不要凭记忆或历史直接回答。',
    'error.kwsUnavailable': '唤醒模块不可用：未安装 sherpa-onnx 原生模块，可用长按说话代替',
    'error.ttsPlayerMissing': '远程 TTS 播放器未注入（请先调用 setAudioPlayer）',
    'error.kwsInit': 'KWS 初始化失败：sherpa-onnx 未提供可用的 createKeywordSpotter 方法',
    'error.gatewayNotReady': 'AI 网关未就绪：无法生成回复',
    'error.toolOnRn': '工具由网关执行，此回调不应在 RN 侧触发',
    'error.dbFailed': '数据库操作失败',
    'error.dbTimeout': '数据库操作超时',
    'error.llmTimeout': '大模型响应超时，请稍后再试',
    'error.llmEmpty': '大模型返回空内容，请稍后再试',
    'error.asrTimeout': '识别超时，请再说一遍',
    'error.ttsTimeout': '播报超时，已跳过',
    'soothe.asr': '抱歉，我没听清楚，请再说一遍。',
    'soothe.tts': '抱歉，播报出了点问题，文字是：{text}',
    'soothe.llm': '抱歉，我这边暂时想不出来，请稍后再试。',
    'soothe.slow.asr': '正在识别中，请稍等…',
    'soothe.slow.llm': '让我想想…',
    'soothe.slow.tts': '马上说给你听…',
    // 按钮/状态
    'btn.idle': '按住说话 / 点击唤醒',
    'btn.wake': '已唤醒',
    'btn.listening': '正在听…',
    'btn.thinking': '思考中…',
    'btn.speaking': '播报中（点击打断）',
    'status.label': '状态',
    'settings.langZh': '中文',
    'settings.langEn': 'English',
    // 内置工具描述与格式化
    'tool.location': '获取设备当前位置（经纬度、城市/地址）。用户问“我在哪”“附近”“现在的位置”等位置相关问题时调用，不要凭记忆回答。',
    'tool.time': '获取当前本地时间（日期、时分、星期）。用户问“几点”“今天几号”“星期几”时调用，不要凭记忆回答。',
    'tool.locationMissing': '当前位置未获取到（设备未授权定位或暂无 GPS 信号）。',
    'tool.locationAt': '当前位置：{where}（纬度 {lat}，经度 {lng}）',
    'tool.locationCoords': '纬度 {lat}，经度 {lng}（来自设备定位）',
    'tool.timeNow': '当前本地时间：{date} {time}',
    // Skill 描述
    'skill.location': '查询当前位置',
    'skill.time': '查询当前时间',
    'skill.locMatch': '我在哪|哪儿|哪里|附近|位置|定位|address|where|nearby',
    'skill.timeMatch': '几点|现在.*时间|今天.*号|星期几|what time|current time|weekday',
    'hint.idle': '说「你好小熊」或点击小熊头像唤醒',
    'hint.preparing': '模型加载中…',
    'hint.wake': '已唤醒，请说话',
    'wake.ack': '我在',
    'wake.stillThere': '还在吗？',
    'wake.bye': '我先休息了，有事再叫我。',
    'hint.listening': '正在听…',
    'hint.recognizing': '识别中…',
    'hint.asr': '识别到：{text}',
    'hint.thinking': '思考中…',
    'hint.llmDone': '回复完成',
    'hint.speaking': '正在播报…',
    'hint.done': '待唤醒',
    'hint.bargeIn': '已打断，重新开始',
    'hint.error': '出错了，请重试',
    'card.you': '我说',
    'card.queued': '排队 {n}',
    'card.youPlaceholder': '说点什么吧…',
    'card.thinking': '思考',
    'card.assistant': '小熊',
    'card.done': '完成',
    'card.generating': '生成中',
    'settings.title': '设置',
    'settings.language': '语言',
    'settings.theme': '主题',
    'settings.theme.default': '星蓝',
    'settings.theme.purple': '幻紫',
    'settings.theme.teal': '青碧',
    'settings.theme.amber': '暖橙',
    'settings.theme.rose': '玫红',
    'settings.theme.ocean': '海蓝',
    'settings.theme.green': '翠绿',
    'settings.theme.gold': '鎏金',
    'settings.groupCommon': '通用设置',
    'settings.groupWake': '唤醒设置',
    'settings.groupVad': '语音检测(VAD)',
    'settings.vadEndpoint': '静音结束',
    'settings.vadSensitivity': '灵敏度',
    'settings.vadMax': '最长说话',
    'settings.sensLow': '低',
    'settings.sensMedium': '中',
    'settings.sensHigh': '高',
    'settings.groupOther': '其他设置',
    'settings.debugMode': '调试模式',
    'settings.debugHint': '开启后显示调试信息',
    'settings.voice': '播报音色',
    'settings.voiceDefault': '系统默认',
    'settings.fontSize': '字体大小',
    'settings.fontColor': '字体颜色',
    'settings.fontWeight': '字体粗细',
    'settings.orbAvatar': '小熊头像',
    'settings.weightThin': '细',
    'settings.weightNormal': '常规',
    'settings.weightMedium': '中等',
    'settings.weightBold': '粗',
    'settings.colorTheme': '默认',
    'settings.colorWarm': '暖白',
    'settings.colorMint': '薄荷',
    'settings.colorSky': '天蓝',
    'settings.colorRose': '粉',
    'settings.groupBg': '背景设置',
    'settings.bgSolid': '纯色',
    'settings.bgGlow': '微光',
    'settings.bgGradient': '渐变',
    'settings.glowIntensity': '微光强度',
    'settings.glowSubtle': '弱',
    'settings.glowNormal': '中',
    'settings.glowStrong': '强',
    'settings.bgImage': '背景图片',
    'settings.bgCamera': '拍照',
    'settings.bgPick': '相册',
    'settings.bgClear': '清除图片',
    'settings.wakeTimeout': '唤醒后无响应',
    'settings.wakePrompt': '挽留等待',
    'settings.wakeExit': '休眠等待',
    'settings.seconds': '{n} 秒',
    'settings.close': '关闭',
    'settings.hint': '点击灵犀唤醒或退下；说「你好小熊」也可唤醒。唤醒后无响应会自动退下。',
    'phase.preparing': '准备中…',
    'phase.idle': '待唤醒',
    'phase.wake': '已唤醒',
    'phase.listening': '正在听',
    'phase.recognizing': '识别中',
    'phase.thinking': '思考中',
    'phase.speaking': '正在播报',
    'phase.bargeIn': '已打断',
  },
  'en-US': {
    'app.title': 'Xiaoxiong Voice',
    'kws.keyword': 'hi xiaoxiong',
    'ai.systemPrompt': 'You are Xiaoxiong, a concise and conversational voice assistant. Follow the skill guidance to call tools for data/report questions.',
    'ai.skillGuide': '[Available skills · dynamically configured on server] Below are operational guides for this assistant. When a matching scenario arises, strictly follow the guide to call tools instead of answering from memory or history.',
    'error.kwsUnavailable': 'Wake-word module unavailable (sherpa-onnx native module missing). Use push-to-talk instead.',
    'error.ttsPlayerMissing': 'Remote TTS player not injected (call setAudioPlayer first)',
    'error.kwsInit': 'KWS init failed: sherpa-onnx has no usable createKeywordSpotter method',
    'error.gatewayNotReady': 'AI gateway not ready: cannot generate a reply',
    'error.toolOnRn': 'Tools run in the gateway; this callback should not fire on the RN side',
    'error.dbFailed': 'Database operation failed',
    'error.dbTimeout': 'Database operation timed out',
    'error.llmTimeout': 'LLM response timed out. Please try again.',
    'error.llmEmpty': 'LLM returned an empty response. Please try again.',
    'error.asrTimeout': 'Recognition timed out. Please say that again.',
    'error.ttsTimeout': 'Playback timed out, skipped.',
    'soothe.asr': 'Sorry, I did not catch that. Could you say it again?',
    'soothe.tts': 'Sorry, playback had an issue. The text was: {text}',
    'soothe.llm': 'Sorry, I am having trouble thinking right now. Please try again shortly.',
    'soothe.slow.asr': 'Recognizing, please hold on…',
    'soothe.slow.llm': 'Let me think…',
    'soothe.slow.tts': 'One moment…',
    'btn.idle': 'Hold to talk / tap to wake',
    'btn.wake': 'Awake',
    'btn.listening': 'Listening…',
    'btn.thinking': 'Thinking…',
    'btn.speaking': 'Speaking (tap to interrupt)',
    'status.label': 'Status',
    'settings.langZh': 'Chinese',
    'settings.langEn': 'English',
    'tool.location': "Get the device current location (lat/lng, city/address). Call when the user asks where they are or about nearby places; do not answer from memory.",
    'tool.time': 'Get current local time (date, hour/minute, weekday). Call when the user asks the time, date, or weekday.',
    'tool.locationMissing': 'Current location unavailable (permission denied or no GPS).',
    'tool.locationAt': 'Current location: {where} ({lat}, {lng})',
    'tool.locationCoords': 'Device location: {lat}, {lng}',
    'tool.timeNow': 'Current local time: {date} {time}',
    'skill.location': 'Query current location',
    'skill.time': 'Query current time',
    'skill.locMatch': 'where|nearby|location|我在哪|哪儿|哪里|附近|位置|定位',
    'skill.timeMatch': 'what time|current time|weekday|几点|现在.*时间|今天.*号|星期几',
    'hint.idle': 'Say "Hi Xiaoxiong" or tap the avatar to wake',
    'hint.preparing': 'Loading model…',
    'hint.wake': 'Awake, go ahead',
    'wake.ack': "I'm here",
    'wake.stillThere': 'Still there?',
    'wake.bye': 'I will rest now, call me anytime.',
    'hint.listening': 'Listening…',
    'hint.recognizing': 'Recognizing…',
    'hint.asr': 'Heard: {text}',
    'hint.thinking': 'Thinking…',
    'hint.llmDone': 'Reply ready',
    'hint.speaking': 'Speaking…',
    'hint.done': 'Standby',
    'hint.bargeIn': 'Interrupted, restart',
    'hint.error': 'Something went wrong',
    'card.you': 'I said',
    'card.queued': '{n} queued',
    'card.youPlaceholder': 'Say something…',
    'card.thinking': 'Thinking',
    'card.assistant': 'Xiaoxiong',
    'card.done': 'Done',
    'card.generating': 'Generating',
    'settings.title': 'Settings',
    'settings.language': 'Language',
    'settings.theme': 'Theme',
    'settings.theme.default': 'Nebula',
    'settings.theme.purple': 'Violet',
    'settings.theme.teal': 'Teal',
    'settings.theme.amber': 'Amber',
    'settings.theme.rose': 'Rose',
    'settings.theme.ocean': 'Ocean',
    'settings.theme.green': 'Green',
    'settings.theme.gold': 'Gold',
    'settings.groupCommon': 'General',
    'settings.groupWake': 'Wake',
    'settings.groupVad': 'Voice detection (VAD)',
    'settings.vadEndpoint': 'Silence end',
    'settings.vadSensitivity': 'Sensitivity',
    'settings.vadMax': 'Max speech',
    'settings.sensLow': 'Low',
    'settings.sensMedium': 'Medium',
    'settings.sensHigh': 'High',
    'settings.groupOther': 'Other',
    'settings.debugMode': 'Debug mode',
    'settings.debugHint': 'Show debug info when enabled',
    'settings.voice': 'Voice',
    'settings.voiceDefault': 'System default',
    'settings.fontSize': 'Font size',
    'settings.fontColor': 'Font color',
    'settings.fontWeight': 'Font weight',
    'settings.orbAvatar': 'Xiaoxiong avatar',
    'settings.weightThin': 'Thin',
    'settings.weightNormal': 'Normal',
    'settings.weightMedium': 'Medium',
    'settings.weightBold': 'Bold',
    'settings.colorTheme': 'Default',
    'settings.colorWarm': 'Warm',
    'settings.colorMint': 'Mint',
    'settings.colorSky': 'Sky',
    'settings.colorRose': 'Rose',
    'settings.groupBg': 'Background',
    'settings.bgSolid': 'Solid',
    'settings.bgGlow': 'Glow',
    'settings.bgGradient': 'Gradient',
    'settings.glowIntensity': 'Glow intensity',
    'settings.glowSubtle': 'Subtle',
    'settings.glowNormal': 'Normal',
    'settings.glowStrong': 'Strong',
    'settings.bgImage': 'Background image',
    'settings.bgCamera': 'Take photo',
    'settings.bgPick': 'Album',
    'settings.bgClear': 'Clear image',
    'settings.wakeTimeout': 'After wake, no response',
    'settings.wakePrompt': 'Retain after',
    'settings.wakeExit': 'Sleep after',
    'settings.seconds': '{n}s',
    'settings.close': 'Close',
    'settings.hint': 'Tap Lingxi to wake or dismiss; say "Hi Xiaoxiong" to wake. Auto-exits after no response.',
    'phase.preparing': 'Preparing…',
    'phase.idle': 'Standby',
    'phase.wake': 'Awake',
    'phase.listening': 'Listening',
    'phase.recognizing': 'Recognizing',
    'phase.thinking': 'Thinking',
    'phase.speaking': 'Speaking',
    'phase.bargeIn': 'Interrupted',
  },
};

let current: Locale = 'zh-CN';
const listeners = new Set<() => void>();

export function getLocale(): Locale { return current; }

export async function initLocale(): Promise<Locale> {
  try {
    const saved = await storage.getItem('app.locale');
    if (saved === 'zh-CN' || saved === 'en-US') current = saved;
  } catch {
    // 读取失败保持默认语言；不写内存假持久化，偏好写仍走 AsyncStorage
  }
  return current;
}

export async function setLocale(l: Locale): Promise<void> {
  // 先落盘再改内存：避免"内存变了但重启丢失"的不一致
  await storage.setItem('app.locale', l);
  current = l;
  listeners.forEach(fn => fn());
}

export function onLocaleChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function t(key: string, params?: Record<string, string>): string {
  let s = DICT[current][key] ?? DICT['zh-CN'][key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) s = s.replace(`{${k}}`, v);
  }
  return s;
}

/** 根据事件类型取提示文案（供 App 顶部使用） */
export function hintFor(type: string, text?: string): string {
  switch (type) {
    case 'preparing': return t('hint.preparing');
    case 'wake': return t('hint.wake');
    case 'listening': return t('hint.listening');
    case 'recognizing': return t('hint.recognizing');
    case 'speechStart': return t('hint.recognizing');
    case 'asrFinal': return t('hint.asr', { text: text?.slice(0, 24) ?? '' });
    case 'llmStart': return t('hint.thinking');
    case 'llmDone': return t('hint.llmDone');
    case 'ttsStart': return t('hint.speaking');
    case 'ttsEnd': return t('hint.done');
    case 'bargeIn': return t('hint.bargeIn');
    case 'error': return t('hint.error');
    default: return t('hint.idle');
  }
}
