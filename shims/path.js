// path 的 RN shim（posix 风格）
const path = {
  resolve: (...parts) => '/' + parts.filter(Boolean).join('/').replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/'),
  join: (...parts) => parts.join('/').replace(/\/+/g, '/'),
  basename: (p, ext) => {
    const b = String(p).split('/').pop() || '';
    return ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b;
  },
  dirname: p => String(p).split('/').slice(0, -1).join('/') || '/',
  isAbsolute: p => String(p).startsWith('/'),
  sep: '/',
  delimiter: ':',
  normalize: p => String(p).replace(/\/+/g, '/'),
  relative: (_from, to) => to,
  extname: p => {
    const b = String(p).split('/').pop() || '';
    const i = b.lastIndexOf('.');
    return i > 0 ? b.slice(i) : '';
  },
};
path.posix = path;
path.win32 = path;
module.exports = path;
