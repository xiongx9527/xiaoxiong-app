// child_process 的 RN shim：RN 不能执行 shell，调用时抛错
const noop = () => undefined;
module.exports = {
  exec: (...args) => {
    const cb = args.find(a => typeof a === 'function');
    const err = new Error('[RN shim] child_process 不可用');
    if (cb) cb(err, '', '');
    return { kill: noop };
  },
  execSync: () => { throw new Error('[RN shim] child_process.execSync 不可用'); },
  spawn: () => ({ on: noop, stdout: { on: noop }, stderr: { on: noop } }),
};
