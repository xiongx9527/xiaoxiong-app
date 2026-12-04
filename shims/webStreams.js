// 极简 ReadableStream shim：RN/Hermes 没有全局 ReadableStream，expo 的 fetch 层在解析响应时
// 会访问它。不用 web-streams-polyfill（会让 App 崩），这里只提供最小可实例化的类，
// 满足「全局存在 + 基本方法」即可；手写 MCP 客户端用 response.text()，不需要真流式能力。
(function () {
  if (typeof globalThis.ReadableStream !== 'undefined') return;
  function MinReadableStream() {
    this.locked = false;
  }
  MinReadableStream.prototype.getReader = function () {
    var self = this;
    return {
      read: function () { return Promise.resolve({ value: undefined, done: true }); },
      cancel: function () { self.locked = false; return Promise.resolve(); },
      releaseLock: function () { self.locked = false; },
      closed: Promise.resolve(),
    };
  };
  MinReadableStream.prototype.pipeThrough = function () { return this; };
  MinReadableStream.prototype.pipeTo = function () { return Promise.resolve(); };
  MinReadableStream.prototype.cancel = function () { return Promise.resolve(); };
  MinReadableStream.prototype.tee = function () { return [this, this]; };
  globalThis.ReadableStream = MinReadableStream;
  if (typeof globalThis.WritableStream === 'undefined') {
    globalThis.WritableStream = function () {
      this.getWriter = function () {
        return { write: function () { return Promise.resolve(); }, close: function () { return Promise.resolve(); }, releaseLock: function () {} };
      };
    };
  }
  if (typeof globalThis.TransformStream === 'undefined') {
    globalThis.TransformStream = function () {
      this.readable = new globalThis.ReadableStream();
      this.writable = new globalThis.WritableStream();
    };
  }
})();
