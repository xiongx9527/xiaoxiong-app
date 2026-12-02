/**
 * 全局 crypto polyfill：RN Hermes 没有 Web Crypto 的 crypto.randomUUID()，
 * 但 AgentScope 的 Msg/Event/Agent 大量使用它生成 id。
 *
 * 用纯 JS 实现 UUID v4（无需原生模块）。randomUUID 仅用于生成消息/事件 id，
 * 不用于安全敏感场景，Math.random 足够。
 */
function randomUUID() {
  const hex = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < 36; i++) {
    if (i === 8 || i === 13 || i === 18 || i === 23) out += '-';
    else if (i === 14) out += '4'; // version 4
    else if (i === 19) out += hex[(Math.random() * 4 | 0) + 8]; // variant 8/9/a/b
    else out += hex[Math.random() * 16 | 0];
  }
  return out;
}

const cryptoPolyfill = {
  randomUUID,
  getRandomValues: (arr) => {
    for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
    return arr;
  },
};

// 注入全局；若宿主已提供（部分 RN 版本有部分实现）只补缺失的方法
if (typeof globalThis.crypto === 'undefined') {
  globalThis.crypto = cryptoPolyfill;
} else {
  if (!globalThis.crypto.randomUUID) globalThis.crypto.randomUUID = randomUUID;
  if (!globalThis.crypto.getRandomValues) globalThis.crypto.getRandomValues = cryptoPolyfill.getRandomValues;
}

export default cryptoPolyfill;
