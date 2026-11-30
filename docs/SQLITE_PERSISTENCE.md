# 持久化（Node.js 侧 adapter）

## 架构

```
RN 业务层 → sqliteBridge（通用接口，src/core/storage/sqliteBridge.ts）
              │ channel 消息 (db.init / db.set / db.get / db.history.*)
              ▼
Node.js 侧 nodejs-assets/nodejs-project/
  index.js            入口与消息路由
  service/
    aiService.js      AI 编排
    dbService.js      db.* 消息路由
    dbAdapter.js      持久化 adapter（委托 mapper）
    tools/ skills/    本地工具与 Skill 路由
  orm/                ← ORM / Mapper 层
    client.js         连接 + 迁移（SqlSessionFactory）
    schema.js         表定义（Entity）
    mapper.js         数据访问（BaseMapper，CRUD 全走 ORM）
    drizzle/          ORM 迁移文件
```

业务层只依赖 `sqliteBridge` 的接口，**不关心底层存储**；后续要换数据库只改 adapter。

## ORM（Drizzle ORM）

- 采用 **Drizzle ORM**（纯 TS/JS，无原生引擎，适合 nodejs-mobile 嵌入环境），与现有 gateway 一致。
- `schema.js` 声明 `kv` / `conversation` 两张表；
- `dbAdapter.js` 的 `insert/select/where/orderBy/onConflictDoUpdate` 全部由 ORM 生成 SQL，**业务层不写裸 SQL**；
- 建表走 Drizzle migrator + `drizzle/0000_init.sql`（标准 ORM 迁移流程），不手工执行建表 SQL。

## 数据可靠性

- `dbPath` 由 RN 侧注入设备文件系统绝对路径（如 `Documents/xiaoxiong.db`）；
- WAL 模式，写入可靠；
- **App 重启、版本更新数据不丢**（数据不在内存，也不随 bundle 更新被清掉）；
- 不使用内存兜底：驱动缺失或 dbPath 未注入时明确报错。

## 驱动依赖

`nodejs-assets/nodejs-project/package.json`:
- `drizzle-orm@^0.45.4`
- `better-sqlite3@^12.4.1`（需随 nodejs-assets 一起打包进 App 原生工程）

> nodejs-mobile 打包原生模块时，better-sqlite3 需要针对 iOS/Android 预编译。若打包困难，可在 adapter 层替换为其它 Drizzle 支持的 SQLite 驱动（如 `@sqlite.org/sqlite-wasm`），上层接口不变。

## 使用

```ts
import { sqlite } from './src/core/storage/sqliteBridge';

// App 启动时（Node.js runtime ready 后）注入路径
await sqlite.init(documentsPath + '/xiaoxiong.db');

// KV 偏好/状态
await sqlite.kvSet('last_model', 'qwen');
const v = await sqlite.kvGet<string>('last_model');

// 对话历史
await sqlite.appendMessage(sessionId, 'user', '你好');
const history = await sqlite.getHistory(sessionId, 50);
```
