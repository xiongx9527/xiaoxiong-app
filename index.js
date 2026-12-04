/**
 * @format
 */

// AgentScope 依赖 crypto.randomUUID()，RN Hermes 没有，必须最早注入 polyfill
import './shims/crypto';
// RN/Hermes 没有全局 ReadableStream，expo fetch 层需要，注入极简 shim（无外部依赖，不会崩）
import './shims/webStreams';

import { AppRegistry } from 'react-native';

// 全局 JS 错误捕获：把错误写到 global 与日志，便于真机定位（RN 红屏信息 syslog 抓不到）
const _origError = console.error;
console.error = (...args) => {
  const msg = args.map(a => (a instanceof Error ? a.stack || a.message : String(a))).join(' ');
  globalThis.__LAST_JS_ERROR__ = msg;
  _origError('[JSERR]', ...args);
};
if (globalThis.ErrorUtils) {
  const prev = globalThis.ErrorUtils.getGlobalHandler();
  globalThis.ErrorUtils.setGlobalHandler((error, isFatal) => {
    globalThis.__LAST_JS_ERROR__ = `${isFatal ? 'FATAL ' : ''}${error?.stack || error?.message || error}`;
    _origError('[JSERR-GLOBAL]', error);
    if (prev) prev(error, isFatal);
  });
}
import App from './App';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);
