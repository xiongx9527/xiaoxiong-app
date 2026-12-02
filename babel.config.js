module.exports = {
  presets: ['module:@react-native/babel-preset'],
  // AgentScope 依赖 zod v4，其 dist 用 `export *` 转发命名空间，RN 的 Babel 默认不转换
  plugins: ['@babel/plugin-transform-export-namespace-from'],
};
