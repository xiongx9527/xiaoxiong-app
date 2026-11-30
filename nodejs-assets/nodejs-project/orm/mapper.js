/**
 * Mapper 层（等价 MyBatis-Plus 的 BaseMapper）：封装所有表的数据访问。
 * Service 只调 Mapper，不直接写 Drizzle 查询、更不写 SQL。
 */

'use strict';

const { getDb, schema } = require('./client');
const { eq, desc } = require('drizzle-orm');

// ── KV Mapper ────────────────────────────────────────
const kvMapper = {
  async upsert(key, value) {
    const rec = {
      key: String(key),
      value: typeof value === 'string' ? value : JSON.stringify(value),
      updatedAt: Date.now(),
    };
    await getDb().insert(schema.kv).values(rec)
      .onConflictDoUpdate({ target: schema.kv.key, set: { value: rec.value, updatedAt: rec.updatedAt } });
  },
  async get(key) {
    const rows = await getDb().select().from(schema.kv)
      .where(eq(schema.kv.key, String(key))).limit(1);
    if (!rows.length) return null;
    try { return JSON.parse(rows[0].value); } catch { return rows[0].value; }
  },
};

// ── 对话历史 Mapper ──────────────────────────────────
const conversationMapper = {
  async append(sessionId, role, content) {
    await getDb().insert(schema.conversation).values({
      sessionId, role, content, createdAt: Date.now(),
    });
  },
  async list(sessionId, limit = 50) {
    const rows = await getDb().select({
      role: schema.conversation.role,
      content: schema.conversation.content,
      createdAt: schema.conversation.createdAt,
    }).from(schema.conversation)
      .where(eq(schema.conversation.sessionId, sessionId))
      .orderBy(desc(schema.conversation.createdAt))
      .limit(limit);
    return rows.reverse();
  },
};

module.exports = { kvMapper, conversationMapper };
