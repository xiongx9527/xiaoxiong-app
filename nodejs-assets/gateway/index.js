/**
 * 嵌入式 Node.js 网关入口（nodejs-mobile）。
 *
 * 分层：
 *   index.js              入口：只做组装与启动
 *   controller/           通信层：协议解析、消息路由、错误封装
 *   service/              AI 编排、持久化 adapter、本地 tools/skills
 *   orm/                  ORM / Mapper（Drizzle）
 *   orm/drizzle/          迁移文件
 *
 * 与 RN 通过 nodejs-mobile channel 做 IPC（ai.* / db.* / tool.* 消息）。
 */

'use strict';

const channel = require('nodejs-mobile-react-native').channel;
const db = require('./service/dbAdapter');
const tools = require('./service/tools');
const { createSkills } = require('./service/skills');
const { createAiService } = require('./service/aiService');
const { createDbService } = require('./service/dbService');
const { createController } = require('./controller');

// 组装各层
const skills = createSkills(tools);
const aiService = createAiService({ skills, channel });
const dbService = createDbService({ db, channel });
const controller = createController({ channel, aiService, dbService, toolService: tools });

// 启动：绑定 channel 监听
controller.bind();

channel.send({ type: 'ai.done', id: 'boot', text: 'gateway ready' });
