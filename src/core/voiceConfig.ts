/** 系统 TTS 音色配置：从设备可用 voices 中选中文声音 */
import { useEffect, useState } from 'react';
import { getAvailableVoicesAsync, VoiceQuality, type Voice } from 'expo-speech';
import { storage } from './storage';

const KEY = 'app.voiceId';
type Listener = () => void;
const listeners = new Set<Listener>();
let selectedId: string | null = null; // null=系统默认
let voices: Voice[] = [];
let loaded = false;

function notify(): void { listeners.forEach(l => l()); }

export async function loadVoices(): Promise<Voice[]> {
  if (loaded) return voices;
  loaded = true;
  try { voices = await getAvailableVoicesAsync(); } catch { voices = []; }
  selectedId = await storage.getItem(KEY);
  notify();
  return voices;
}

export function getVoices(langPrefix = 'zh'): Voice[] {
  return voices.filter(v => v.language.toLowerCase().startsWith(langPrefix));
}
export function getSelectedVoiceId(): string | null { return selectedId; }
export function findVoice(id: string | null): Voice | undefined {
  return voices.find(v => v.identifier === id);
}
/** 默认音色：中文里质量最高（VoiceQuality 数字越大越好）的 */
export function defaultVoice(): Voice | undefined {
  const zh = getVoices('zh');
  return zh.slice().sort((a, b) => (b.quality === VoiceQuality.Enhanced ? 1 : 0) - (a.quality === VoiceQuality.Enhanced ? 1 : 0))[0];
}
export async function setVoice(id: string | null): Promise<void> {
  selectedId = id;
  notify();
  try { if (id) await storage.setItem(KEY, id); else await storage.removeItem(KEY); } catch {}
}
export function onVoiceChange(cb: Listener): () => void { listeners.add(cb); return () => { listeners.delete(cb); }; }
export function useVoice(): { selectedId: string | null; voices: Voice[] } {
  const [sid, setSid] = useState(selectedId);
  const [vs] = useState(voices);
  useEffect(() => {
    const fn = () => setSid(selectedId);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return { selectedId: sid, voices: vs };
}
