// MCP SDK 的 stdio client 在 RN 不可用（需要 node:process/stream/cross-spawn）。
// 本项目只用 streamable-http transport，stdio 类永不实例化——打包时用空实现替代，
// 避免 Metro 解析 node: 内置模块失败。
class StdioClientTransport {
  constructor() { throw new Error('[RN] MCP stdio transport 不可用，请用 streamable-http'); }
}
module.exports = { StdioClientTransport };
