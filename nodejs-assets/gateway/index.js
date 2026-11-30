/**
 * 嵌入式 Node.js 网关入口（nodejs-mobile）。
 *
 * 职责边界：
 *   RN 侧：KWS/VAD/ASR/TTS 原生推理 + 音频 I/O + UI，把识别文本发网关
 *   网关：AgentScope Agent + MCP + 本地/远程 Skill + 工具 + SQLite（纯 JS/TS 编排）
 *
 * 分层：
 *   index.js       入口：组装与启动
 *   controller/    IPC 协议解析/路由/错误封装
 *   service/       AI 编排、MCP、工具、Skill、持久化
 *   orm/           Drizzle ORM/Mapper + drizzle 迁移
 */

'use strict';

const channel = require('nodejs-mobile-react-native').channel;
const db = require('./service/dbAdapter');
const { createMcpService } = require('./service/mcpService');
const { createToolService } = require('./service/tools');
const { createSkillRouter, defaultLocalSkills } = require('./service/skills');
const { createAiService } = require('./service/aiService');
const { createDbService } = require('./service/dbService');
const { createApiService } = require('./service/apiService');
const { createController } = require('./controller');

// 组装各层
const mcpService = createMcpService({ channel });
const toolService = createToolService({ mcpService });
const skillRouter = createSkillRouter(toolService);
skillRouter.registerLocal(defaultLocalSkills(toolService));
const aiService = createAiService({ skillRouter, toolService, mcpService });
const dbService = createDbService({ db, channel });
const apiService = createApiService({ channel });
const controller = createController({
  channel,
  services: { aiService, mcpService, skillRouter, dbService, apiService },
});

// 启动
controller.bind();
channel.send({ type: 'ai.done', id: 'boot', text: 'gateway ready' });
