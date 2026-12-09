/**
 * 恢复默认设置：清除所有 app.* 偏好键。
 * 各配置模块在进程重启后重新 load 会回到默认值，因此需提示用户重启应用。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

export async function resetAllSettings(): Promise<void> {
  const keys = await AsyncStorage.getAllKeys();
  const appKeys = keys.filter(k => k.startsWith('app.'));
  if (appKeys.length) await AsyncStorage.multiRemove(appKeys);
}
