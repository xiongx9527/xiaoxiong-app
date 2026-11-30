/**
 * ORM 客户端层：Drizzle 连接 + 迁移（等价 MyBatis 的 SqlSessionFactory）。
 * 只管连接与会话，不含业务 CRUD。
 */

'use strict';

const path = require('path');
const Database = require('better-sqlite3');
const { drizzle } = require('drizzle-orm/better-sqlite3');
const { migrate } = require('drizzle-orm/better-sqlite3/migrator');
const schema = require('./schema');

let db = null;

function init(dbPath) {
  if (db) return db;
  if (!dbPath) throw new Error('[orm] 缺少 dbPath（需 RN 注入 Documents/Files 下的绝对路径）');
  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: path.join(__dirname, 'drizzle') });
  return db;
}

function getDb() {
  if (!db) throw new Error('[orm] 未初始化，请先 init(dbPath)');
  return db;
}

function close() {
  if (!db) return;
  try { db.$client?.close?.(); } catch { /* ignore */ }
  db = null;
}

module.exports = { init, getDb, close, schema };
