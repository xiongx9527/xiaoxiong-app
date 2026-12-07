/**
 * OAuth 用户 token 存储（expo-secure-store，keychain/keystore）。
 * token 由服务端 OAuth 工具换取后存这里，MCP 请求时注入 X-SQLBOT-TOKEN 头。
 * 按 provider 区分（如 askdata），未来其他授权服务可直接复用。
 */
import * as SecureStore from 'expo-secure-store';

const KEY_PREFIX = 'oauth_token_';
const HEADER_KEY_PREFIX = 'oauth_token_header_';

/** 保存 token（按 provider） */
export async function saveOAuthToken(provider: string, token: string): Promise<void> {
  await SecureStore.setItemAsync(KEY_PREFIX + provider, token);
}

/** 读取 token；不存在/失败返回 null（静默，不影响未授权工具） */
export async function getOAuthToken(provider: string): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(KEY_PREFIX + provider);
  } catch {
    return null;
  }
}

/** 保存 token 请求头名（由服务端 oauth_authorize_url 返回，不写死在客户端） */
export async function saveOAuthTokenHeader(provider: string, header: string): Promise<void> {
  await SecureStore.setItemAsync(HEADER_KEY_PREFIX + provider, header);
}
/** 读取 token 请求头名 */
export async function getOAuthTokenHeader(provider: string): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(HEADER_KEY_PREFIX + provider);
  } catch {
    return null;
  }
}

/** 删除 token（401 过期时清掉，下次重新授权） */
export async function clearOAuthToken(provider: string): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(KEY_PREFIX + provider);
  } catch { /* ignore */ }
}

/** 清除 token + header 缓存（设置页手动清除授权用） */
export async function clearOAuthAll(provider: string): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(KEY_PREFIX + provider);
    await SecureStore.deleteItemAsync(HEADER_KEY_PREFIX + provider);
  } catch { /* ignore */ }
}
