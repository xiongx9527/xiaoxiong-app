/**
 * 网络质量检测（纯后台）：
 * - 连不上：只由 NetInfo.isConnected 决定（不依赖服务端，health 挂了不误判断网）
 * - 强/中/弱：对 API 域名做轻量探测测 RTT（延迟）。
 *   iOS 的 NetInfo.details.strength 实测为 null，无法用信号强度分级，故改用 RTT。
 */
import NetInfo, { type NetInfoState } from '@react-native-community/netinfo';
import { API_BASE } from '../config';

export type NetworkQuality = 'strong' | 'medium' | 'weak' | 'offline';

type Listener = (q: NetworkQuality) => void;
const listeners = new Set<Listener>();
let unsubscribe: (() => void) | null = null;
let probeTimer: ReturnType<typeof setInterval> | null = null;
let quality: NetworkQuality = 'strong';
let lastState: NetInfoState | null = null;
let rtt: number | null = null;

/** 调试用：最近一次实测信息（含 RTT 与原始信号强度） */
export interface NetworkInfo {
  quality: NetworkQuality;
  strength: number | null;
  type: string;
  rtt: number | null;
}
let lastInfo: NetworkInfo = { quality: 'strong', strength: null, type: 'unknown', rtt: null };
export function getNetworkInfo(): NetworkInfo { return lastInfo; }

export function onNetworkChange(cb: Listener): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function getNetworkQuality(): NetworkQuality { return quality; }

/** 兼容旧调用：只要不是「连不上」就算在线 */
export function isNetworkOnline(): boolean { return quality !== 'offline'; }

/** 分级标准：RTT <300ms 强，300–800ms 中，≥800ms/探测超时 弱，未探测到 中 */
function evaluate(state: NetInfoState): NetworkQuality {
  if (state.isConnected === false) return 'offline';
  if (rtt === null) return 'medium';
  if (rtt < 300) return 'strong';
  if (rtt < 800) return 'medium';
  return 'weak';
}

function apply(state: NetInfoState): void {
  lastState = state;
  const details = state.details as { strength?: number | null } | null;
  const next = evaluate(state);
  lastInfo = {
    quality: next,
    strength: typeof details?.strength === 'number' ? details.strength : null,
    type: state.type,
    rtt,
  };
  if (quality === next) return;
  quality = next;
  listeners.forEach(l => l(next));
}

/** 对 API 域名发一次 HEAD 计时；探测失败只让强弱回落到「中」，不判断网 */
async function probeRtt(): Promise<void> {
  if (!API_BASE) return;
  const start = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3000);
  try {
    await fetch(API_BASE, { method: 'HEAD', signal: ctrl.signal });
    rtt = Date.now() - start;
  } catch {
    rtt = null;
  } finally {
    clearTimeout(timer);
  }
  if (lastState) apply(lastState);
}

/** 启动后台检测（幂等）：订阅 NetInfo + 定时探测域名 RTT */
export function startNetworkMonitor(): void {
  if (unsubscribe) return;
  void NetInfo.fetch().then(state => apply(state)).catch(() => undefined);
  unsubscribe = NetInfo.addEventListener(state => apply(state));
  void probeRtt();
  probeTimer = setInterval(() => void probeRtt(), 15000);
}

/** 停止检测 */
export function stopNetworkMonitor(): void {
  unsubscribe?.();
  unsubscribe = null;
  if (probeTimer) { clearInterval(probeTimer); probeTimer = null; }
  quality = 'strong';
  lastState = null;
  rtt = null;
}
