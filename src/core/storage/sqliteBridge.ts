/**
 * SQLite 持久化桥接（RN 侧通用接口）：把读写请求经 channel 发给 Node.js 侧 dbAdapter。
 *
 * 业务层只用这里的 API，不关心底层是 SQLite 还是要换成别的存储——
 * 后续替换实现只需改本文件（adapter 层）。
 * 数据落设备文件系统，App 重启 / 版本更新都不丢；不使用内存兜底。
 */

import { sendToNode, onNodeMessage, type NodeMessage } from '../nodejs/runtime';
import { t } from '../i18n';

let seq = 0;

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  created_at: number;
}

interface DbResult extends NodeMessage {
  type: 'db.result';
  id: string;
  ok: boolean;
  value?: unknown;
  rows?: ChatMessage[];
  driver?: string;
  error?: string;
}

function requestClean(payload: Record<string, unknown>, timeoutMs = 10000): Promise<any> {
  const id = `db-${++seq}`;
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const off = onNodeMessage((msg: NodeMessage) => {
      const r = msg as DbResult;
      if (r.type !== 'db.result' || r.id !== id) return;
      off(); clearTimeout(timer);
      if (!r.ok) reject(new Error(r.error ?? t('error.dbFailed')));
      else resolve(r);
    });
    timer = setTimeout(() => { off(); reject(new Error(t('error.dbTimeout'))); }, timeoutMs);
    try {
      sendToNode({ type: payload.type as any, id, ...payload } as NodeMessage);
    } catch (e) {
      off(); clearTimeout(timer); reject(e);
    }
  });
}

export const sqlite = {
  /** dbPath 由 App 注入 Documents/Files 下的绝对路径（重启/更新不丢） */
  init: (dbPath: string) => requestClean({ type: 'db.init', dbPath }),
  kvSet: (key: string, value: unknown) => requestClean({ type: 'db.set', key, value }),
  kvGet: <T = unknown>(key: string) => requestClean({ type: 'db.get', key }).then(r => r.value as T | null),
  appendMessage: (sessionId: string, role: 'user' | 'assistant', content: string) =>
    requestClean({ type: 'db.history.append', sessionId, role, content }),
  getHistory: (sessionId: string, limit = 50) =>
    requestClean({ type: 'db.history.get', sessionId, limit }).then(r => (r.rows ?? []) as ChatMessage[]),
};
