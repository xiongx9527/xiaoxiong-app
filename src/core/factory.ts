/**
 * 组装工厂：根据配置创建一套语音组件与会话。
 * 切换 ASR/LLM/TTS 的端侧/API 实现只改配置，不改业务代码。
 */

import { config } from '../config';
import { t } from './i18n';
import { VoiceSession } from './session/VoiceSession';
import { SherpaKws } from './voice/adapters/sherpaKws';
import { SileroVad } from './voice/adapters/vad';
import { ApiAsr, SherpaAsr } from './voice/adapters/asrAdapters';
import { ApiLlm, LlamaRnLlm } from './voice/adapters/llmAdapters';
import { ApiTts, SherpaTts, SystemTts } from './voice/adapters/ttsAdapters';
import { createAiHandler } from './ai/handler';
import { createAgentScopeHandler } from './ai/agentScopeHandler';
import { ToolRegistry } from './ai/tools';
import { SkillRouter } from './ai/skills';
import { startNodeRuntime } from './nodejs/runtime';
import { createNodeJsAiHandler } from './nodejs/NodeJsAiHandler';
import { McpClient } from './mcp/client';
import { registerMcpTools } from './mcp/toolBridge';
import { loadRemoteSkills } from './skills/remote';
import { registerBuiltinTools } from './tools/builtinTools';
import { registerBuiltinSkills } from './skills/builtinSkills';
import type { VoiceComponents } from './voice/types';

export interface BuiltVoice {
  session: VoiceSession;
  components: VoiceComponents;
  tools: ToolRegistry;
  skills: SkillRouter;
}

export function buildVoiceSession(): BuiltVoice {
  const keywords = config.session.keywords.includes('__WAKE_WORD__')
    ? [t('kws.keyword')]
    : config.session.keywords;
  const kws = new SherpaKws({
    keywords,
    threshold: config.session.kwsThreshold,
  });
  const vad = new SileroVad({ silenceMs: config.session.endpointSilenceMs });

  const asr = config.asr.backend === 'api' && config.asr.api
    ? new ApiAsr(config.asr.api)
    : new SherpaAsr(config.asr.sherpa?.modelType ?? 'zipformer', config.asr.sherpa?.modelDir);

  const llm = config.llm.backend === 'api' && config.llm.api
    ? new ApiLlm(config.llm.api)
    : new LlamaRnLlm(config.llm.llama);

  const tts = config.tts.backend === 'api' && config.tts.api
    ? new ApiTts(config.tts.api)
    : config.tts.backend === 'system'
      ? new SystemTts()
      : new SherpaTts(config.tts.sherpa?.modelType ?? 'vits', config.tts.sherpa?.modelDir);

  const tools = new ToolRegistry();
  const skills = new SkillRouter();

  // 内置本地能力：定位 / 时间（工具 + Skill），默认开启
  if (config.builtins?.location !== false || config.builtins?.time !== false) {
    registerBuiltinTools(tools);
    registerBuiltinSkills(skills);
  }

  // Handler 优先级（与现有 gateway 对齐，AgentScope 优先）：
  // 1) AgentScope TS：Agent + Toolkit（本地/MCP 工具）+ 远程 Skill 指引注入 sysPrompt
  // 2) 嵌入式 Node.js：设备内 Node.js 承载 AI 编排
  // 3) 简单 Handler：端侧/API LLM + JS 侧 Skill 路由
  const agentScope = config.llm.api
    ? createAgentScopeHandler({ llm: config.llm.api }, tools)
    : null;
  const nodeReady = !agentScope && startNodeRuntime();
  const nodeHandler = nodeReady ? createNodeJsAiHandler() : null;
  const aiHandler = agentScope ?? nodeHandler ?? createAiHandler({ llm, tools, skills });

  const components: VoiceComponents = { kws, vad, asr, llm, tts, aiHandler };
  const session = new VoiceSession(components, config.session);
  return { session, components, tools, skills };
}

/** 异步初始化 MCP 网关工具 + 远程 Skill（不阻塞会话构建；失败不影响本地能力） */
export async function initRemoteCapabilities(
  tools: ToolRegistry,
  skills: SkillRouter,
): Promise<{ mcpTools: string[]; remoteSkills: number }> {
  let mcpTools: string[] = [];
  if (config.mcp?.enabled && config.mcp.url) {
    try {
      const client = new McpClient({
        name: config.mcp.name ?? 'xiaoxiong-mcp',
        url: config.mcp.url,
        transport: config.mcp.transport ?? 'streamable-http',
        headers: config.mcp.headers ?? (config.mcp.apiKey
          ? { Authorization: `Bearer ${config.mcp.apiKey}` } : undefined),
        keepAliveMs: config.mcp.keepAliveMs ?? 30000,
        debug: config.debug,
      });
      await client.connect();
      const loaded = await registerMcpTools(client, tools, { only: config.mcp.only });
      mcpTools = loaded.map(t => t.name);
    } catch (err) {
      if (config.debug) console.warn('[mcp] 初始化失败:', err);
    }
  }

  let remoteSkills = 0;
  if (config.remoteSkills?.baseUrl) {
    try {
      remoteSkills = await loadRemoteSkills({ ...config.remoteSkills, debug: config.debug });
      // 远程 Skill 正文由 createAiHandler 注入 systemPrompt（见 ai/handler.ts）。
    } catch (err) {
      if (config.debug) console.warn('[remote skills] 初始化失败:', err);
    }
  }
  return { mcpTools, remoteSkills };
}
