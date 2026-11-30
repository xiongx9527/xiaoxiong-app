/**
 * 本地工具集（Node.js 网关侧）。
 * 与 RN 侧 ToolRegistry 通过 tool.call / tool.result 消息桥接。
 * 新增工具：在 tools/ 下加文件并在此登记。
 */

'use strict';

const channel = require('nodejs-mobile-react-native').channel;

/** 调用 RN 侧已注册的工具（本地或 MCP），等待 tool.result */
function callRemoteTool(id, name, args) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      channel.removeListener?.('message', onMessage);
      reject(new Error(`工具 ${name} 调用超时`));
    }, 15000);
    function onMessage(msg) {
      if (!msg || msg.type !== 'tool.result' || msg.id !== id) return;
      clearTimeout(timeout);
      channel.removeListener?.('message', onMessage);
      resolve(msg.result);
    }
    channel.addListener('message', onMessage);
    channel.send({ type: 'tool.call', id, name, args });
  });
}

/** 内置示例工具：当前时间（RN 侧未注册时本地兜底） */
const localTools = {
  get_time: () => new Date().toISOString(),
};

async function callTool(name, args, id) {
  if (localTools[name]) return localTools[name](args);
  return callRemoteTool(id, name, args);
}

module.exports = { callTool, localTools };
