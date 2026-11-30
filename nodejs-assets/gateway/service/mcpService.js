/**
 * MCP 服务（网关侧）：基于 AgentScope TS 的 HTTPMCPClient。
 *
 * HTTPMCPClient 原生支持 sse / streamable-http 双协议，session 由 SDK 管理。
 * 额外做定时探活（listTools）与失效重连（close+connect），应对服务端重启。
 * 工具注册进 AgentScope Toolkit，供 Agent function calling 使用。
 */

'use strict';

const { t } = require('../i18n');

function createMcpService({ channel }) {
  let client = null;
  let toolkit = null;
  let keepAliveTimer = null;
  let config = null;
  let connected = false;

  function loadSdk() {
    try {
      return {
        mcp: require('@agentscope-ai/agentscope/mcp'),
        tool: require('@agentscope-ai/agentscope/tool'),
      };
    } catch {
      return null;
    }
  }

  async function connect(cfg) {
    config = cfg || config;
    if (!config?.url) return { ok: false, error: t('mcp.noUrl') };
    const sdk = loadSdk();
    if (!sdk?.mcp?.HTTPMCPClient) return { ok: false, error: t('mcp.sdkMissing') };

    const headers = config.headers || (config.apiKey
      ? { Authorization: `Bearer ${config.apiKey}` } : undefined);
    client = new sdk.mcp.HTTPMCPClient({
      name: config.name || 'xiaoxiong-mcp',
      transportType: config.transport === 'sse' ? 'sse' : 'streamable-http',
      url: config.url,
      ...(headers ? { transportOpts: { requestInit: { headers } } } : {}),
    });
    await client.connect();
    // Toolkit 注册 MCP 工具
    toolkit = new sdk.tool.Toolkit({ tools: [] });
    await toolkit.registerMCPClient({ client });
    connected = true;
    startKeepAlive();
    return { ok: true };
  }

  function startKeepAlive() {
    const ms = config?.keepAliveMs ?? 30000;
    if (ms <= 0 || keepAliveTimer) return;
    keepAliveTimer = setInterval(() => { void probe(); }, ms);
  }

  async function probe() {
    if (!connected || !client?.listTools) return;
    try {
      await client.listTools();
    } catch {
      // session 失效或服务重启：重连（Toolkit 的 MCPTool 经 getClient 自动拿到新连接）
      await reconnect();
    }
  }

  async function reconnect() {
    if (!client) return;
    connected = false;
    await client.close();
    await client.connect();
    connected = true;
    channel.send({ type: 'mcp.reconnected' });
  }

  async function listTools() {
    if (!client?.listTools) return [];
    const tools = await client.listTools();
    return (tools ?? []).map(x => ({
      name: String(x.name ?? ''),
      description: x.description ?? '',
      inputSchema: x.inputSchema,
    }));
  }

  async function callTool(name, args) {
    const result = await client.callTool({ name, arguments: args || {} });
    const texts = (result?.content ?? []).map(x => x.text ?? '').filter(Boolean);
    const joined = texts.join('\n');
    if (result?.isError) throw new Error(joined || t('mcp.callFailed'));
    return joined;
  }

  function getToolkit() { return toolkit; }

  async function close() {
    if (keepAliveTimer) { clearInterval(keepAliveTimer); keepAliveTimer = null; }
    await client?.close?.();
    client = null; connected = false;
  }

  return { connect, reconnect, listTools, callTool, getToolkit, close, isConnected: () => connected };
}

module.exports = { createMcpService };
