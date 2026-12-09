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
  /** 关联的报表/列表 payload JSON（数据报表/数据列表，历史里可完整渲染） */
  payload?: string;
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
      session_id TEXT, role TEXT, content TEXT, created_at INTEGER, payload TEXT
    );
  `);
  // 兼容旧库：没有 payload 列时补上
  const cols = db.getAllSync<{ name: string }>('PRAGMA table_info(chat_history)').map(c => c.name);
  if (!cols.includes('payload')) db.execSync('ALTER TABLE chat_history ADD COLUMN payload TEXT');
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
  appendMessage: async (sessionId: string, role: 'user' | 'assistant', content: string, payload?: string): Promise<void> => {
    getDb().runSync(
      'INSERT INTO chat_history (session_id, role, content, created_at, payload) VALUES (?, ?, ?, ?, ?)',
      sessionId, role, content, Date.now(), payload ?? null,
    );
  },
  /** 给最近一条消息补上 payload（报表/列表在 LLM 生成中 emit，早于 assistant 回复存库，所以挂到最新消息） */
  attachPayloadToLastAssistant: async (sessionId: string, payload: string): Promise<void> => {
    getDb().runSync(
      'UPDATE chat_history SET payload = ? WHERE id = (SELECT id FROM chat_history WHERE session_id = ? ORDER BY id DESC LIMIT 1)',
      payload, sessionId,
    );
  },
  getHistory: async (sessionId: string, limit = 50): Promise<ChatMessage[]> => {
    return getDb().getAllSync<ChatMessage>(
      'SELECT role, content, created_at, payload FROM chat_history WHERE session_id = ? ORDER BY id DESC LIMIT ?',
      sessionId, limit,
    ).reverse();
  },
  /** 清除历史：days=0 全部清除；否则删除 N 天前的数据 */
  clearHistory: async (days = 0): Promise<void> => {
    if (days <= 0) getDb().runSync('DELETE FROM chat_history');
    else {
      const before = Date.now() - days * 24 * 60 * 60 * 1000;
      getDb().runSync('DELETE FROM chat_history WHERE created_at < ?', before);
    }
  },
  /** 所有会话近 N 天的消息（按时间倒序再正序），用于「所有对话」视图 */
  getRecentHistory: async (days: number, limit = 200): Promise<ChatMessage[]> => {
    const since = Date.now() - Math.max(1, days) * 24 * 60 * 60 * 1000;
    return getDb().getAllSync<ChatMessage>(
      'SELECT role, content, created_at, payload FROM chat_history WHERE created_at >= ? ORDER BY id DESC LIMIT ?',
      since, limit,
    ).reverse();
  },
  /** 所有会话列表：每个 session 最新一条的时间 + 首条用户问题作为标题 */
  listSessions: async (limit = 50): Promise<{ session_id: string; title: string; updated_at: number }[]> => {
    const rows = getDb().getAllSync<{ session_id: string; content: string; updated_at: number }>(`
      SELECT c.session_id, c.content, c.created_at AS updated_at
      FROM chat_history c
      INNER JOIN (
        SELECT session_id, MAX(id) AS max_id FROM chat_history GROUP BY session_id
      ) m ON c.id = m.max_id
      ORDER BY c.id DESC LIMIT ?
    `, limit);
    return rows.map(r => {
      const first = getDb().getAllSync<{ content: string }>(
        "SELECT content FROM chat_history WHERE session_id = ? AND role = 'user' ORDER BY id ASC LIMIT 1",
        r.session_id,
      )[0];
      return { session_id: r.session_id, title: first?.content?.slice(0, 40) || '新会话', updated_at: r.updated_at };
    });
  },
};
