/**
 * gray-matter 的 RN shim：AgentScope 用它解析 SKILL.md 的 YAML front matter。
 * RN 上不加载本地技能文件，这里返回空 data + 原文，保证模块能加载且调用不崩。
 */
module.exports = function matter(content = '') {
  return { data: {}, content: String(content), orig: String(content), language: '', engines: {} };
};
module.exports.default = module.exports;
