/**
 * 持久化 adapter：委托 ORM Mapper，保持对 service 层的稳定接口。
 * 不直接持有 Drizzle 连接、不写查询；连接/迁移在 orm/client，CRUD 在 orm/mapper。
 */

'use strict';

const ormClient = require('../orm/client');
const { kvMapper, conversationMapper } = require('../orm/mapper');

module.exports = {
  init: (dbPath) => ormClient.init(dbPath),
  kvSet: (key, value) => kvMapper.upsert(key, value),
  kvGet: (key) => kvMapper.get(key),
  appendMessage: (sessionId, role, content) => conversationMapper.append(sessionId, role, content),
  history: (sessionId, limit) => conversationMapper.list(sessionId, limit),
  close: () => ormClient.close(),
  getDriver: () => 'drizzle+better-sqlite3',
};
