/**
 * 通信层 Controller：统一处理 RN ↔ Node.js 的 channel 消息。
 *
 * 职责：
 * - 协议解析：校验 msg.type / id，识别 ai.* / db.* / tool.* 路由
 * - 分发：把消息转给对应 service，不承担业务逻辑
 * - 错误封装：service 抛错统一回 error 消息（带 id 配对）
 *
 * 与 service 分离：service 只做业务编排，不关心消息格式。
 */

'use strict';

function createController({ channel, aiService, dbService, toolService }) {
  /** 路由表：type 前缀 → handler */
  const routes = {
    'ai.': (msg) => aiService.handleRequest(String(msg.text || ''), msg.id),
    'db.': (msg) => dbService.handle(msg),
    'tool.': (msg) => toolService?.handle?.(msg),
  };

  function replyError(id, err) {
    channel.send({
      type: id && String(id).startsWith('db-') ? 'db.result' : 'ai.error',
      id,
      ok: false,
      error: String(err?.message ?? err),
    });
  }

  async function handle(msg) {
    if (!msg || typeof msg.type !== 'string') return;
    // 找最长匹配的路由前缀
    const prefix = Object.keys(routes)
      .filter(p => msg.type.startsWith(p))
      .sort((a, b) => b.length - a.length)[0];
    if (!prefix) {
      replyError(msg.id, new Error(`未知消息类型: ${msg.type}`));
      return;
    }
    try {
      await routes[prefix](msg);
    } catch (err) {
      replyError(msg.id, err);
    }
  }

  /** 绑定 channel 监听，返回卸载函数 */
  function bind() {
    const listener = (msg) => { void handle(msg); };
    channel.addListener('message', listener);
    return () => channel.removeListener?.('message', listener);
  }

  return { handle, bind };
}

module.exports = { createController };
