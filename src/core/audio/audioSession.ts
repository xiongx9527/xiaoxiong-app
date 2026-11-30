/**
 * 音频会话管理：封装 @rn-media/audio-session，处理录音/播放的音频焦点与类别切换。
 *
 * 用途（与现有 App 的半双工/打断一致）：
 * - 监听/识别时激活录音会话（category=record/playAndRecord）
 * - TTS 播报时切到播放会话（category=playback）
 * - 来电/其它 App 抢占、播报期间打断时正确释放与恢复
 *
 * 依赖状态：@rn-media/audio-session 属于 afkcodes/timbre(rn-media) 预发布项目，
 * 目前尚未发布到 npm（README: "v0.1, pre-release — nothing is on npm yet"），
 * 只能从源码 workspace 消费。因此本模块是【可选增强项】：
 * - 未接入该包时全部降级为空操作，不影响 MVP 主闭环（唤醒→ASR→LLM→TTS→打断）；
 * - 接入后（本地 workspace link 或未来发布）自动生效，获得来电/耳机插拔等系统级音频焦点处理；
 * - speech 场景默认用「暂停而非 Duck」策略，由调用方传入 mixWithOthers=false 实现。
 */

export type AudioCategory = 'record' | 'playback' | 'playAndRecord' | 'ambient';

export interface AudioSessionOptions {
  category?: AudioCategory;
  /** 是否支持蓝牙输出（TTS 播报常用） */
  allowBluetooth?: boolean;
  /** 混音：与背景音乐共存 */
  mixWithOthers?: boolean;
  /** 是否激活（false = 仅设置类别不激活） */
  activate?: boolean;
}

type NativeAudioSession = {
  setCategory?: (opts: Record<string, unknown>) => Promise<void>;
  setActive?: (active: boolean, opts?: Record<string, unknown>) => Promise<void>;
  activate?: (opts?: Record<string, unknown>) => Promise<void>;
  deactivate?: (opts?: Record<string, unknown>) => Promise<void>;
  addEventListener?: (event: string, cb: (e: unknown) => void) => void;
  removeEventListener?: (event: string, cb: (e: unknown) => void) => void;
};

let native: NativeAudioSession | null = null;
let available = false;

/** 动态加载；失败返回 null（降级为空操作） */
function load(): NativeAudioSession | null {
  if (native) return native;
  // 优先 @rn-media/audio-session（源码 workspace link 后可用）；回退到已发布的同类包
  for (const name of [
    '@rn-media/audio-session',
    '@rn-media/audio-session/src',
    'react-native-audio-session',
  ]) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require(name);
      const candidate = mod?.default ?? mod;
      if (candidate && typeof candidate === 'object') {
        native = candidate as NativeAudioSession;
        available = true;
        return native;
      }
    } catch { /* 尝试下一个 */ }
  }
  return null;
}

export function isAudioSessionAvailable(): boolean {
  load();
  return available;
}

/** 切换音频类别并按需激活。返回是否实际执行（未安装依赖时为 false）。 */
export async function configureAudioSession(opts: AudioSessionOptions = {}): Promise<boolean> {
  const n = load();
  if (!n) return false;
  const category = opts.category ?? 'playAndRecord';
  const payload: Record<string, unknown> = {
    category,
    allowBluetooth: opts.allowBluetooth ?? true,
    mixWithOthers: opts.mixWithOthers ?? false,
  };
  if (typeof n.setCategory === 'function') await n.setCategory(payload);
  if (opts.activate !== false) {
    if (typeof n.setActive === 'function') await n.setActive(true);
    else if (typeof n.activate === 'function') await n.activate(payload);
  }
  return true;
}

/** 释放音频会话（播报结束/会话停止时调用） */
export async function releaseAudioSession(): Promise<boolean> {
  const n = load();
  if (!n) return false;
  if (typeof n.setActive === 'function') await n.setActive(false);
  else if (typeof n.deactivate === 'function') await n.deactivate();
  return true;
}

/** 监听音频焦点被抢占（打断/OtherApp 抢占）：返回取消监听函数 */
export function onAudioInterrupted(cb: (reason?: string) => void): () => void {
  const n = load();
  if (!n?.addEventListener) return () => undefined;
  const handler = (e: unknown) => {
    const reason = (e as { reason?: string } | null)?.reason;
    cb(reason);
  };
  n.addEventListener('interruption', handler);
  return () => n.removeEventListener?.('interruption', handler);
}
