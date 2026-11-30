/**
 * 持久化偏好：只使用 AsyncStorage（不落内存兜底）。
 *
 * 不使用内存降级的原因：语言/主题偏好必须跨重启保存，内存态会让用户每次启动都回到默认值，
 * 属于"假持久化"。未安装 AsyncStorage 时明确抛错，由调用方决定是否禁用相关设置。
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

export const storage = {
  getItem(k: string): Promise<string | null> {
    return AsyncStorage.getItem(k);
  },
  setItem(k: string, v: string): Promise<void> {
    return AsyncStorage.setItem(k, v);
  },
  removeItem(k: string): Promise<void> {
    return AsyncStorage.removeItem(k);
  },
};
