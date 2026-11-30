/**
 * 组装工厂：根据配置创建一套语音组件与会话。
 * 切换 ASR/LLM/TTS 的端侧/API 实现只改配置，不改业务代码。
 */

import { config } from '../config';
import { VoiceSession } from './session/VoiceSession';
import { SherpaKws } from './voice/adapters/sherpaKws';
import { SileroVad } from './voice/adapters/vad';
import { ApiAsr, SherpaAsr } from './voice/adapters/asrAdapters';
import { ApiLlm, LlamaRnLlm } from './voice/adapters/llmAdapters';
import { ApiTts, SherpaTts, SystemTts } from './voice/adapters/ttsAdapters';
import { createAiHandler } from './ai/handler';
import { ToolRegistry } from './ai/tools';
import { SkillRouter } from './ai/skills';
import { startNodeRuntime } from './nodejs/runtime';
import { createNodeJsAiHandler } from './nodejs/NodeJsAiHandler';
import type { VoiceComponents } from './voice/types';

export interface BuiltVoice {
  session: VoiceSession;
  components: VoiceComponents;
  tools: ToolRegistry;
  skills: SkillRouter;
}

export function buildVoiceSession(): BuiltVoice {
  const kws = new SherpaKws({
    keywords: config.session.keywords,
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

  // 优先用嵌入式 Node.js 承载 AI 编排（自定义逻辑/工具/Skill）；
  // 未安装或启动失败则回退到端侧 LLM + JS 侧 Skill 路由。
  const nodeReady = startNodeRuntime();
  const nodeHandler = nodeReady ? createNodeJsAiHandler() : null;
  const aiHandler = nodeHandler ?? createAiHandler({ llm, tools, skills });

  const components: VoiceComponents = { kws, vad, asr, llm, tts, aiHandler };
  const session = new VoiceSession(components, config.session);
  return { session, components, tools, skills };
}
