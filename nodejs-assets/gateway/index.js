/**
 * 嵌入式 Node.js 网关入口（nodejs-mobile）。
 *
 * 分层：
 *   index.js            入口：组装各层、分发 channel 消息
 *   service/            AI 编排、持久化(Drizzle ORM)、schema
 *   skills/             本地 Skill 路由
 *   tools/              本地工具与 RN/MCP 工具桥接
 *   drizzle/            ORM 迁移
 *
 * 通过 channel 与 RN 通信：ai.* / db.* 消息。
 */

'use strict';

const channel = require('nodejs-mobile-react-native').channel;
const db = require('./service/dbAdapter');
const tools = require('./service/tools');
const { createSkills } = require('./service/skills');
const { createAiService } = require('./service/aiService');
const { createDbService } = require('./service/dbService');

const skills = createSkills(tools);
const ai = createAiService({ skills, channel });
const dbService = createDbService({ db, channel });

channel.addListener('message', (msg) => {
  if (!msg) return;
  if (msg.type === 'ai.request') {
    ai.handleRequest(String(msg.text || ''), msg.id).catch((err) => {
      channel.send({ type: 'ai.error', id: msg.id, error: String(err) });
    });
  } else if (typeof msg.type === 'string' && msg.type.startsWith('db.')) {
    void dbService.handle(msg);
  }
});

channel.send({ type: 'ai.done', id: 'boot', text: 'gateway ready' });
