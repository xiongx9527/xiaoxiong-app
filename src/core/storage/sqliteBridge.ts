/**
 * SQLite 持久化（RN 本地实现，基于 expo-sqlite）。
 *
 * 之前经 nodejs 网关转发到 Node 侧 dbAdapter；网关移除后改为 RN 侧直接使用
 * expo-sqlite，API 保持不变，业务层无需改动。数据落设备文件系统，重启/更新不丢。
 */

import { openDatabaseSync, type SQLiteDatabase } from 'expo-sqlite';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  created_at: number;
}

let db: SQLiteDatabase | null = null;

function getDb(dbPath?: string): SQLiteDatabase {
  if (db) return db;
  // expo-sqlite 用数据库名（相对 Documents）；若传入绝对路径则取其文件名
  const name = dbPath ? dbPath.split('/').pop()! : 'xiaoxiong.db';
  db = openDatabaseSync(name);
  db.execSync(`
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS chat_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT, role TEXT, content TEXT, created_at INTEGER
    );
  `);
  return db;
}

export const sqlite = {
  init: async (dbPath?: string): Promise<void> => {
    getDb(dbPath);
  },
  kvSet: async (key: string, value: unknown): Promise<void> => {
    getDb().runSync('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)', key, JSON.stringify(value));
  },
  kvGet: async <T = unknown>(key: string): Promise<T | null> => {
    const row = getDb().getAllSync<{ value: string }>('SELECT value FROM kv WHERE key = ?', key)[0];
    if (!row) return null;
    try { return JSON.parse(row.value) as T; } catch { return row.value as unknown as T; }
  },
  appendMessage: async (sessionId: string, role: 'user' | 'assistant', content: string): Promise<void> => {
    getDb().runSync(
      'INSERT INTO chat_history (session_id, role, content, created_at) VALUES (?, ?, ?, ?)',
      sessionId, role, content, Date.now(),
    );
  },
  getHistory: async (sessionId: string, limit = 50): Promise<ChatMessage[]> => {
    return getDb().getAllSync<ChatMessage>(
      'SELECT role, content, created_at FROM chat_history WHERE session_id = ? ORDER BY id DESC LIMIT ?',
      sessionId, limit,
    ).reverse();
  },
};
