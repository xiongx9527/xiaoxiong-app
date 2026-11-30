/**
 * 持久化 service（Node.js 网关侧）：封装 Drizzle adapter，处理 db.* 消息。
 */

'use strict';

function createDbService({ db, channel }) {
  async function handle(msg) {
    const id = msg.id;
    try {
      switch (msg.type) {
        case 'db.init':
          db.init(msg.dbPath);
          channel.send({ type: 'db.result', id, ok: true, driver: db.getDriver() });
          break;
        case 'db.set':
          await db.kvSet(msg.key, msg.value);
          channel.send({ type: 'db.result', id, ok: true });
          break;
        case 'db.get':
          channel.send({ type: 'db.result', id, ok: true, value: await db.kvGet(msg.key) });
          break;
        case 'db.history.append':
          await db.appendMessage(msg.sessionId, msg.role, msg.content);
          channel.send({ type: 'db.result', id, ok: true });
          break;
        case 'db.history.get':
          channel.send({ type: 'db.result', id, ok: true, rows: await db.history(msg.sessionId, msg.limit) });
          break;
        default:
          break;
      }
    } catch (e) {
      channel.send({ type: 'db.result', id, ok: false, error: String(e) });
    }
  }

  return { handle };
}

module.exports = { createDbService };
