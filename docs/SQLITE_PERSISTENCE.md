# 持久化（RN 本地 expo-sqlite）

## 架构

```
RN 业务层 → sqliteBridge（src/core/storage/sqliteBridge.ts）
              │ expo-sqlite openDatabaseSync
              ▼
设备文件系统 xiaoxiong.db（Documents 下）
  kv            偏好/状态 KV
  chat_history  历史对话（含报表/列表 payload）
```

之前经 nodejs 网关转发到 Node 侧 `dbAdapter`；网关移除后改为 RN 侧直接使用 `expo-sqlite`，API 保持不变。没有 IPC，没有 Drizzle ORM，没有 `better-sqlite3` 原生模块。

## 表结构

```sql
CREATE TABLE kv (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE chat_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  role TEXT,          -- user / assistant
  content TEXT,
  created_at INTEGER,
  payload TEXT        -- 报表/列表 payload JSON，可在历史里完整渲染
);
```

旧库缺 `payload` 列时会自动 `ALTER TABLE` 补上，无需迁移脚本。

## API

| 方法 | 说明 |
| --- | --- |
| `init(dbPath?)` | 打开数据库并建表；传绝对路径时取文件名（expo-sqlite 用数据库名，相对 Documents） |
| `kvSet(key, value)` / `kvGet<T>(key)` | 偏好/状态；value 走 JSON 序列化 |
| `appendMessage(sessionId, role, content, payload?)` | 追加一条消息 |
| `attachPayloadToLastAssistant(sessionId, payload)` | 给最近一条 assistant 消息补 payload |
| `getHistory(sessionId, limit?)` | 当前会话历史（按时间正序） |
| `getRecentHistory(days, limit?)` | 所有会话近 N 天消息，用于「所有对话」视图 |
| `listSessions(limit?)` | 会话列表：每条 session 的最新时间 + 首条用户问题作标题 |
| `clearHistory(days = 0)` | `days=0` 全清；否则删 N 天前的数据 |

## 数据可靠性

- 数据落设备文件系统，App 重启 / 版本更新不丢；
- LLM 回复逐句累积到 `pendingAssistantText`，结束时合并存一条；超时也把已吐的字合并存一条并标记 `[回答超时]`；
- 报表/列表 payload 在 `emit('dataReport'/'dataList')` 时暂存，随 assistant 回复一起落库（事件顺序：payload 早于回复存库，不能在 App 层 attach）；
- 历史保留天数由设置页配置（1/3/7/15/30），对应 `clearHistory(days)`。

## 使用

```ts
import { sqlite } from './src/core/storage/sqliteBridge';

// App 启动时（无需等 Node runtime）
await sqlite.init();

// KV 偏好/状态
await sqlite.kvSet('last_model', 'qwen');
const v = await sqlite.kvGet<string>('last_model');

// 对话历史
await sqlite.appendMessage(sessionId, 'user', '你好');
const history = await sqlite.getHistory(sessionId, 50);

// 历史维护
await sqlite.clearHistory(3);   // 删除 3 天前
await sqlite.clearHistory();    // 全清
```
