/** 小熊头像：页面可配 + 持久化 + 响应式 */
import { useEffect, useState } from 'react';
import { storage } from './storage';

const KEY = 'app.orbImage';
type Listener = () => void;
const listeners = new Set<Listener>();
let uri: string | null = null;
let loaded = false;

function notify(): void { listeners.forEach(l => l()); }

export async function loadOrbImage(): Promise<void> {
  if (loaded) return;
  loaded = true;
  uri = await storage.getItem(KEY);
  notify();
}

export function getOrbImage(): string | null { return uri; }

export async function setOrbImage(value: string | null): Promise<void> {
  uri = value;
  notify();
  try {
    if (value) await storage.setItem(KEY, value);
    else await storage.removeItem(KEY);
  } catch {}
}

export function onOrbImageChange(cb: Listener): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function useOrbImage(): string | null {
  const [v, setV] = useState(uri);
  useEffect(() => {
    const fn = () => setV(uri);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return v;
}
