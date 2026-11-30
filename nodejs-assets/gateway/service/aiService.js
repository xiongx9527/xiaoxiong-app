/**
 * AI 编排 service（网关侧）：AgentScope TS Agent。
 *
 * Agent = sysPrompt（含远程 Skill 指引）+ Toolkit（本地工具 + MCP 工具）
 * replyStream → 文本增量；Skill 命中则直接处理（不经 LLM）。
 * 未安装 AgentScope 时降级为简单回显。
 */

'use strict';

const { t } = require('../i18n');

function splitTokens(text) {
  return text.match(/[^。！？.!?]+[。！？.!?]?/g) || [text];
}

/** 流式 token → 按句切分并回调（边生成边合成的关键） */
function createSentenceEmitter(onSentence) {
  let buffer = '';
  return (token) => {
    buffer += token;
    const re = /[^。！？.!?]+[。！？.!?]+/g;
    let m; let last = 0;
    while ((m = re.exec(buffer)) !== null) {
      const sentence = buffer.slice(last, m.index + m[0].length).trim();
      if (sentence) onSentence?.(sentence);
      last = m.index + m[0].length;
    }
    buffer = buffer.slice(last);
    return buffer;
  };
}

function createAiService({ skillRouter, toolService, mcpService, llmConfig }) {
  let agent = null;
  let EventType = null;
  let cfg = llmConfig || null;

  function setLlmConfig(next) { cfg = next; agent = null; }

  function loadSdk() {
    try {
      return {
        Agent: require('@agentscope-ai/agentscope/agent').Agent,
        OpenAIChatModel: require('@agentscope-ai/agentscope/model').OpenAIChatModel,
        UserMsg: require('@agentscope-ai/agentscope/message').UserMsg,
        EventType: require('@agentscope-ai/agentscope/event').EventType,
      };
    } catch { return null; }
  }

  function buildSysPrompt() {
    // 远程 Skill 指引由 RN 注入（app.skills），这里从 skillRouter 取描述拼入
    const skills = skillRouter.list().filter(s => s.source === 'remote');
    const guide = skills.length
      ? [t('ai.skillGuide'), ...skills.map(s => `### Skill: ${s.name}\n${s.description}`)].join('\n')
      : '';
    return [t('ai.systemPrompt'), guide].filter(Boolean).join('\n');
  }

  function ensureAgent() {
    if (agent) return agent;
    const sdk = loadSdk();
    if (!sdk || !cfg) return null;
    const model = new sdk.OpenAIChatModel({
      apiKey: cfg.apiKey, baseUrl: cfg.baseUrl,
      modelName: cfg.model, stream: true,
    });
    const toolkit = mcpService.getToolkit();
    agent = new sdk.Agent({ name: 'Xiaoxiong', sysPrompt: buildSysPrompt(), model, toolkit });
    EventType = sdk.EventType;
    return agent;
  }

  /**
   * 流式回复：onToken(token) 逐 token；onSentence(sentence) 按句回调（用于边生成边合成）。
   * 切句在网关做，与 LLM 生成紧耦合；RN 收到句子即可立即调原生 TTS，无需自己攒句等待。
   */
  async function reply(text, onToken, abort, onSentence) {
    const feed = createSentenceEmitter(onSentence);
    const emitToken = (tk) => { onToken(tk); feed(tk); };
    const flush = () => { /* 剩余 buffer 由调用方在 done 时处理 */ };

    // 1) Skill 命中：直接处理，不经 LLM
    const skillReply = await skillRouter.dispatch(text);
    if (skillReply) {
      for (const token of splitTokens(skillReply)) {
        if (abort?.aborted) break;
        emitToken(token);
      }
      return skillReply;
    }

    // 2) AgentScope Agent
    const a = ensureAgent();
    if (a) {
      // 每轮刷新 sysPrompt（远程 Skill 指引可能更新）
      a._sysPrompt = buildSysPrompt();
      const sdk = loadSdk();
      const stream = a.replyStream({ msgs: sdk.UserMsg({ name: 'user', content: text }) });
      let full = '';
      for await (const ev of stream) {
        if (abort?.aborted) break;
        if (ev.type === EventType.TEXT_BLOCK_DELTA) {
          full += ev.delta ?? ''; emitToken(ev.delta ?? '');
        } else if (ev.type === EventType.THINKING_BLOCK_DELTA) {
          // 思考不进 TTS，单独事件
        }
      }
      return full;
    }

    // 3) 兜底回显
    const reply = t('ai.fallback', { text });
    for (const token of splitTokens(reply)) {
      if (abort?.aborted) break;
      emitToken(token);
    }
    return reply;
  }

  return { reply, setLlmConfig };
}

module.exports = { createAiService };
