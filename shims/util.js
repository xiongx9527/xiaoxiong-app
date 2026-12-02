const noop = () => undefined;
module.exports = {
  promisify: fn => fn,
  inspect: x => String(x),
  format: (...args) => args.map(String).join(' '),
  inherits: noop,
  types: { isArray: Array.isArray },
  TextEncoder,
  TextDecoder,
};
