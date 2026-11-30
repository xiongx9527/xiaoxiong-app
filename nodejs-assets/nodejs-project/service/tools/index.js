/**
 * 工具服务（网关侧，全包）：本地工具 + MCP 工具统一入口。
 * 不再桥接 RN —— RN 只发文本，工具调用全部在 nodejs-mobile 网关内完成。
 */

'use strict';

const { t } = require('../../i18n');

function createToolService({ mcpService }) {
  // 本地工具（设备内执行）
  const local = {
    get_time: () => new Date().toISOString(),
  };

  async function callTool(name, args) {
    // mcp__ 前缀 → MCP 工具；否则本地工具
    if (typeof name === 'string' && name.startsWith('mcp__')) {
      return mcpService.callTool(name.slice(5), args);
    }
    if (local[name]) return local[name](args);
    throw new Error(t('tool.notFound', { name }));
  }

  function listLocal() {
    return Object.keys(local).map(name => ({ name, source: 'local' }));
  }

  return { callTool, listLocal, local };
}

module.exports = { createToolService };
