/**
 * Drizzle ORM schema（等价于 MyBatis-Plus 的实体 + Mapper 定义）。
 * 表结构在代码里声明，CRUD 由 ORM 生成 SQL，业务层不写裸 SQL。
 */

'use strict';

const { sqliteTable, text, integer, index } = require('drizzle-orm/sqlite-core');

const kv = sqliteTable('kv', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

const conversation = sqliteTable('conversation', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  sessionId: text('session_id').notNull(),
  role: text('role').notNull(),
  content: text('content').notNull(),
  createdAt: integer('created_at').notNull(),
}, (t) => ({
  sessionIdx: index('idx_conv_session').on(t.sessionId),
}));

module.exports = { kv, conversation };
