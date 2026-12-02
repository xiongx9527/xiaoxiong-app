module.exports = {
  fileURLToPath: p => String(p).replace(/^file:\/\//, ''),
  pathToFileURL: p => ({ href: `file://${p}` }),
  URL,
  URLSearchParams,
};
