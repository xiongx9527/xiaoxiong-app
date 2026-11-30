/**
 * 国际化：zh-CN / en-US。所有 UI 文案走 t(key, params)，禁止硬编码。
 * 偏好持久化到 storage，启动时恢复。
 */

import { storage } from '../storage';

export type Locale = 'zh-CN' | 'en-US';

const DICT: Record<Locale, Record<string, string>> = {
  'zh-CN': {
    'app.title': '小熊语音助手',
    'hint.idle': '说「你好小熊」唤醒我',
    'hint.wake': '已唤醒，请说话',
    'hint.listening': '正在听…',
    'hint.recognizing': '识别中…',
    'hint.asr': '识别到：{text}',
    'hint.thinking': '思考中…',
    'hint.llmDone': '回复完成',
    'hint.speaking': '正在播报…',
    'hint.done': '待唤醒',
    'hint.bargeIn': '已打断，重新开始',
    'hint.error': '出错了，请重试',
    'card.you': '你',
    'card.youPlaceholder': '说点什么吧…',
    'card.thinking': '思考',
    'card.assistant': '小熊',
    'card.done': '完成',
    'card.generating': '生成中',
    'settings.title': '设置',
    'settings.language': '语言',
    'settings.theme': '主题',
    'settings.themeDark': '深色',
    'settings.themeLight': '浅色',
    'settings.close': '关闭',
    'settings.hint': '长按光球说话，点击光球唤醒/打断',
    'phase.idle': '待唤醒',
    'phase.wake': '已唤醒',
    'phase.listening': '正在听',
    'phase.thinking': '思考中',
    'phase.speaking': '正在播报',
    'phase.bargeIn': '已打断',
  },
  'en-US': {
    'app.title': 'Xiaoxiong Voice',
    'hint.idle': 'Say "Hi Xiaoxiong" to wake me',
    'hint.wake': 'Awake, go ahead',
    'hint.listening': 'Listening…',
    'hint.recognizing': 'Recognizing…',
    'hint.asr': 'Heard: {text}',
    'hint.thinking': 'Thinking…',
    'hint.llmDone': 'Reply ready',
    'hint.speaking': 'Speaking…',
    'hint.done': 'Standby',
    'hint.bargeIn': 'Interrupted, restart',
    'hint.error': 'Something went wrong',
    'card.you': 'You',
    'card.youPlaceholder': 'Say something…',
    'card.thinking': 'Thinking',
    'card.assistant': 'Xiaoxiong',
    'card.done': 'Done',
    'card.generating': 'Generating',
    'settings.title': 'Settings',
    'settings.language': 'Language',
    'settings.theme': 'Theme',
    'settings.themeDark': 'Dark',
    'settings.themeLight': 'Light',
    'settings.close': 'Close',
    'settings.hint': 'Long-press the orb to talk, tap to wake/interrupt',
    'phase.idle': 'Standby',
    'phase.wake': 'Awake',
    'phase.listening': 'Listening',
    'phase.thinking': 'Thinking',
    'phase.speaking': 'Speaking',
    'phase.bargeIn': 'Interrupted',
  },
};

let current: Locale = 'zh-CN';
const listeners = new Set<() => void>();

export function getLocale(): Locale { return current; }

export async function initLocale(): Promise<Locale> {
  const saved = await storage.getItem('app.locale');
  if (saved === 'zh-CN' || saved === 'en-US') current = saved;
  return current;
}

export async function setLocale(l: Locale): Promise<void> {
  current = l;
  await storage.setItem('app.locale', l);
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
    case 'wake': return t('hint.wake');
    case 'listening': return t('hint.listening');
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
