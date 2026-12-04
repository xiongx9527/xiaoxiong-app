const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');
const path = require('path');

/**
 * Metro 配置。
 *
 * AgentScope 的 agent/model/formatter 模块顶部 import 了 Node 内置模块（fs/path/...），
 * RN/Hermes 没有这些模块。这里用 resolveRequest 把它们映射到 shims/，
 * 让 AgentScope 的 Agent 编排类能在 RN 打包。业务侧用自定义 ChatModelBase
 * （底层走 XHR）避免 openai SDK 与 ReadableStream 问题。
 */
const shimDir = path.resolve(__dirname, 'shims');
// 每个 node 内置模块单独一个 shim 文件：`import * as fs from "fs"` 需要模块本身导出 fs 对象
const SHIM_MAP = {
  crypto: 'crypto.js',
  'node:crypto': 'crypto.js',
  fs: 'fs.js',
  'fs/promises': 'fs.js',
  path: 'path.js',
  child_process: 'child_process.js',
  util: 'util.js',
  url: 'url.js',
  // ollama SDK 等用 `node:` 前缀 import
  'node:fs': 'fs.js',
  'node:fs/promises': 'fs.js',
  'node:path': 'path.js',
  'node:child_process': 'child_process.js',
  'node:util': 'util.js',
  'node:url': 'url.js',
};

const config = {
  resolver: {
    resolveRequest: (context, moduleName, platform) => {
      if (SHIM_MAP[moduleName]) {
        return { type: 'sourceFile', filePath: path.join(shimDir, SHIM_MAP[moduleName]) };
      }
      if (moduleName === 'gray-matter') {
        return { type: 'sourceFile', filePath: path.join(shimDir, 'gray-matter.js') };
      }
      // MCP SDK 的 index 导出了 stdio client（依赖 node:process/stream），RN 只用 streamable-http，
      // 把 stdio.js 映射成空实现，避免 Metro 解析 node: 内置模块失败。
      if (moduleName.endsWith('stdio.js')) {
        return { type: 'sourceFile', filePath: path.join(shimDir, 'mcp-stdio-empty.js') };
      }
      return context.resolveRequest(context, moduleName, platform);
    },
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
