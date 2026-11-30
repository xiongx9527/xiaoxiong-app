/**
 * 轻量持久化：优先 AsyncStorage（如已安装），否则退化为进程内存。
 * 用于保存语言与主题偏好，避免强依赖额外原生模块。
 */

type Store = {
  getItem(k: string): Promise<string | null>;
  setItem(k: string, v: string): Promise<void>;
};

let nativeStore: Store | null = null;
const memory = new Map<string, string>();

try {
  // 可选依赖；未安装时走内存，不影响运行。
  const mod = require('@react-native-async-storage/async-storage');
  nativeStore = mod.default ?? mod;
} catch {
  nativeStore = null;
}

export const storage: Store = {
  async getItem(k) {
    if (nativeStore) {
      try { return await nativeStore.getItem(k); } catch { /* 降级 */ }
    }
    return memory.get(k) ?? null;
  },
  async setItem(k, v) {
    memory.set(k, v);
    if (nativeStore) {
      try { await nativeStore.setItem(k, v); } catch { /* 降级 */ }
    }
  },
};
