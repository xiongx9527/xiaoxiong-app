// fs 的 RN shim：AgentScope 用 `import * as fs` 需要模块本身就是 fs 对象
const noop = () => undefined;
module.exports = {
  existsSync: () => false,
  statSync: () => ({ isDirectory: () => false, isFile: () => false }),
  readFileSync: () => { throw new Error('[RN shim] fs.readFileSync 不可用'); },
  readdirSync: () => [],
  writeFileSync: noop,
  mkdirSync: noop,
  promises: {
    readFile: async () => { throw new Error('[RN shim] fs.promises.readFile 不可用'); },
    writeFile: async () => undefined,
    mkdir: async () => undefined,
    stat: async () => ({ isDirectory: () => false }),
  },
};
