/**
 * AI Handler 的 RN 侧实现：充分使用 AgentScope。
 *
 * 用 AgentScope 真正的 Agent 类做 Agent 编排：
 * - 系统提示 + 多轮 context + 工具/技能（Toolkit）都由 Agent 管理
 * - replyStream() 产出 AgentEvent 流，TEXT_BLOCK_DELTA 是模型增量文本
 * - 按句回调 onSentence → 边生成边合成 TTS
 *
 * 底层模型用 RnChatModel（继承 AgentScope 的 ChatModelBase，XHR 直连 LLM API），
 * 避开 AgentScope 自带模型的 openai SDK / ReadableStream 依赖（RN 不支持）。
 */

import { Agent } from '@agentscope-ai/agentscope/agent';
import { EventType } from '@agentscope-ai/agentscope/event';
import type { AgentEvent } from '@agentscope-ai/agentscope/event';
import { createMsg, getTextContent } from '@agentscope-ai/agentscope/message';
import type { Msg } from '@agentscope-ai/agentscope/message';
import type { AiHandler } from '../voice/types';
import { config } from '../../config';
import { RnChatModel } from './RnChatModel';
import { t, getLocale } from '../i18n';
import { splitEndSentences } from '../voice/modelPaths';
import { isThinkEnabled } from '../thinkConfig';
import { getLlmConfig } from '../llmConfig';
import { createLocalToolkit } from '../tools';
import { initRemoteMcp, onMcpResourcesChanged } from '../tools/mcpTool';
import { setMcpToolContext, isOAuthAuthorizeTool } from '../auth/oauthFlow';
import {
  fetchSkillList, fetchSkillDetail, matchSkillsByText,
  skillsToManifest, skillsToPromptAddon, setSkillGuidePrefix, remoteSkillDebug,
  type SkillSummary, type RemoteSkill,
} from '../tools/remoteSkill';

/** 渐进披露：清单缓存（refreshMs 复用）；正文按用户问题匹配后按需拉（remoteSkill 内有缓存） */
let skillListCache: SkillSummary[] = [];
let skillListAt = 0;
let skillListFetching: Promise<SkillSummary[]> | null = null;

// 服务端推 resources/list_changed（skill 增删改）：让下次对话重新拉清单
onMcpResourcesChanged(() => {
  skillListAt = 0;
  skillListCache = [];
});

/** 后台预热清单（App 启动时 fire-and-forget，不阻塞） */
export function warmSkillCache(): void {
  const cfg = config.remoteSkills;
  if (!cfg || skillListFetching) return;
  setSkillGuidePrefix(t('ai.skillGuide'));
  skillListFetching = fetchSkillList(cfg.baseUrl, cfg.apiKey, cfg.retryCount ?? 2)
    // 空清单不更新时间戳：启动预热时 MCP 还没握手，REST 可能已下线；
    // 保持 at=0 让首轮对话（MCP 已就绪）重新拉，而不是锁死 refreshMs
    .then(list => { if (list.length) { skillListCache = list; skillListAt = Date.now(); } return list; })
    .catch(() => [])
    .finally(() => { skillListFetching = null; });
}

/** 组装 skill 指引：清单常驻 + 按用户问题命中的 skill 正文（按需拉，最多等 2s） */
async function loadSkillAddon(text: string): Promise<string> {
  const cfg = config.remoteSkills;
  if (!cfg) return '';
  const refreshMs = cfg.refreshMs ?? 300000;
  // 每轮按当前语言刷新前缀：切语言后不必等清单过期（refreshMs）才生效
  setSkillGuidePrefix(t('ai.skillGuide'));

  // 1. 清单：缓存优先，否则预热并最多等 2s
  if (Date.now() - skillListAt >= refreshMs) {
    if (!skillListFetching) warmSkillCache();
    if (skillListFetching) {
      const timeout = new Promise<SkillSummary[]>(r => setTimeout(() => r(skillListCache), 2000));
      await Promise.race([skillListFetching, timeout]);
    }
  }
  if (!skillListCache.length) return '';

  // 2. 正文：本地按 description 匹配，命中才调正文接口（未命中 0 token 开销）
  const manifest = skillsToManifest(skillListCache, t('skill.manifestHint'));
  const matched = matchSkillsByText(text, skillListCache);
  // 记录最近一次命中（debug 面板可验证首轮命中、未走 read_skill 试探轮）
  remoteSkillDebug.lastMatch = matched.length ? matched.map(s => s.name).join(',') : '(无)';
  if (!matched.length) return manifest; // 只放清单 + read_skill 提示，正文交给 LLM 自己读

  const timeout = new Promise<string>(r => setTimeout(() => r(''), 2000));
  const details = await Promise.race([
    Promise.all(matched.map(s => fetchSkillDetail(s.name, cfg.baseUrl, cfg.apiKey, cfg.retryCount ?? 2))),
    timeout.then(() => [] as string[]),
  ]);
  const full: RemoteSkill[] = matched.map((s, i) => ({
    ...s,
    content: Array.isArray(details) ? (details[i] ?? '') : '',
  })).filter(s => s.content);
  return full.length ? skillsToPromptAddon(full) : manifest;
}

export function createRnAiHandler(): AiHandler | null {
  const api = config.llm.api;
  if (!api) return null;

  return async (text: string, ctx) => {
    const model = new RnChatModel({
      modelName: api.model,
      api,
      // 与上层 Promise.race 用同一个超时值（设置页可配），避免底层先 abort 导致设置无效
      timeoutMs: getLlmConfig().llmTimeoutMs,
      signal: ctx.signal,
    });

    // 每轮问题/turnId 的 getter：授权工具（本地 oauth_login + MCP oauth_authorize_url）
    // 据此在用户确认授权后自动续问本轮问题；每轮新建 toolkit + WeakMap 避免状态串味。
    const getContext = () => ({ question: text, turnId: ctx.turnId });

    // 用 AgentScope 的 Agent 做编排；本地工具箱（定位+时间）+ 远程 MCP 工具（天气/问数等）。
    // 远程 MCP 异步注册（连接+工具发现+探活重连），连不上不影响本地工具与基本对话。
    const toolkit = createLocalToolkit(config.builtins, getContext);
    setMcpToolContext(toolkit, getContext);
    // MCP 握手/工具发现 与 skill 指引加载并行：两者互不依赖，串行会叠加两段网络等待。
    // skill 若因 MCP 尚未就绪走了 REST 回退也无妨：空清单不写时间戳，MCP ready 后下一轮重拉。
    const [, skillAddon] = await Promise.all([
      initRemoteMcp(toolkit, config.mcp),
      loadSkillAddon(text), // 远程 skill 指引（购物/问数等场景的操作规则），失败静默不影响对话
    ]);
    // maxIters 放大到 6：1 次回答 + 最多 5 轮工具调用/结果回灌。
    const agent = new Agent({
      name: '小熊助手',
      // 明确告诉 LLM 当前语言环境：否则英文模式下 LLM 可能仍用中文/混合回答，
      // 单位/格式也跟着乱。TTS 按 locale 走，回答语言必须一致。
      sysPrompt: (t('ai.systemPrompt') || '你是小熊助手。')
        + (getLocale().startsWith('en')
          ? '\nAlways respond in English. Use English units and number formats.'
          : '\n始终用中文回答。使用中文单位和数字读法。')
        + (skillAddon ? `\n\n${skillAddon}` : ''),
      model,
      toolkit,
      maxIters: 6,
    });

    // 把 history 转成 AgentScope 的 Msg 结构（充分使用其消息抽象）
    const historyMsgs: Msg[] = ctx.history.map(h =>
      createMsg({ name: h.role, role: h.role, content: h.content }),
    );
    const incoming = createMsg({ name: 'user', role: 'user', content: text });

    let full = '';
    let buffer = '';
    const emitSentence = (sentence: string) => {
      const s = sentence.trim();
      if (!s || ctx.signal.aborted) return;
      ctx.emit({
        type: 'llmDelta', sessionId: ctx.sessionId, timestamp: Date.now(), text: s,
      });
      ctx.onSentence?.(s);
    };

    // 用 AgentScope 的 replyStream 事件流驱动按句播报
    const stream = agent.replyStream({ msgs: [...historyMsgs, incoming] });
    // 授权工具：TOOL_CALL_START 在工具执行前产出，不能在此中断（否则工具 call 根本不执行、
    // 确认框弹不出来）。记录 id，等 TOOL_RESULT_END（工具已执行完、框已弹）再停 agent。
    let oauthToolCallId: string | null = null;
    let oauthTriggered = false;
    // open_link 同理：确认框弹完就停 agent，避免 LLM 下一轮重复调用、弹第二次框
    let openLinkToolCallId: string | null = null;
    let openLinkTriggered = false;
    while (true) {
      const { value: event, done } = await stream.next();
      if (done) {
        // 返回的是最终 Msg（AsyncGenerator 的 return 值）。
        // 只作兜底：Agent 的最终 Msg 可能只含最后一个 text block（如「。」），
        // 不能用它覆盖 TEXT_BLOCK_DELTA 累积出的完整回复。
        const finalMsg = event as unknown as Msg;
        const finalText = finalMsg ? getTextContent(finalMsg) : null;
        if (!full && finalText) {
          full = finalText;
          emitSentence(finalText);
        }
        break;
      }
      const ev = event as AgentEvent;
      // 记录授权工具的 call id（此时工具还没执行，只记 id 不中断）
      if (ev.type === EventType.TOOL_CALL_START && isOAuthAuthorizeTool((ev as { tool_call_name?: string }).tool_call_name)) {
        oauthToolCallId = (ev as { tool_call_id?: string }).tool_call_id ?? null;
      }
      if (ev.type === EventType.TOOL_CALL_START && (ev as { tool_call_name?: string }).tool_call_name === 'open_link') {
        openLinkToolCallId = (ev as { tool_call_id?: string }).tool_call_id ?? null;
      }
      // 工具执行完成（确认框已弹出）才停 agent：避免第二轮 LLM 生成累计触发 12s 超时，
      // 也断掉 LLM 重复调工具的机会。提示语由客户端直接 emit。
      if (ev.type === EventType.TOOL_RESULT_END && oauthToolCallId && (ev as { tool_call_id?: string }).tool_call_id === oauthToolCallId) {
        oauthTriggered = true;
        break;
      }
      if (ev.type === EventType.TOOL_RESULT_END && openLinkToolCallId && (ev as { tool_call_id?: string }).tool_call_id === openLinkToolCallId) {
        openLinkTriggered = true;
        break;
      }
      // 思考链（reasoning）：仅「深度思考」开关开启时才 emit 到思考框
      if (ev.type === EventType.THINKING_BLOCK_DELTA && isThinkEnabled()) {
        const delta = (ev as { delta?: string }).delta ?? '';
        if (delta) {
          ctx.emit({
            type: 'llmThinking', sessionId: ctx.sessionId, timestamp: Date.now(), text: delta,
          });
        }
      }
      if (ev.type === EventType.TEXT_BLOCK_DELTA) {
        const delta = (ev as { delta?: string }).delta ?? '';
        full += delta;
        buffer += delta;
        // 按句切分：凑够一句就播，实现边生成边合成
        const sentences = splitEndSentences(buffer);
        if (sentences.length > 1) {
          for (const s of sentences.slice(0, -1)) emitSentence(s);
          buffer = sentences[sentences.length - 1];
        }
      }
    }
    if (oauthTriggered) {
      // 终止 agent 的 generator（不再消费后续 LLM 生成），避免残留请求/重复调工具
      void stream.return?.(undefined as never).catch(() => {});
      // 客户端直接给用户一句提示（不依赖服务端 skill 是否写了这句）
      const hint = t('oauth.requested');
      ctx.emit({ type: 'llmDelta', sessionId: ctx.sessionId, timestamp: Date.now(), text: hint });
      ctx.onSentence?.(hint);
      return hint;
    }
    if (openLinkTriggered) {
      void stream.return?.(undefined as never).catch(() => {});
      // 工具已秒回并弹框：客户端直接回一句提示，不再让 LLM 生成（否则会再弹一次确认框）
      const hint = t('tool.openLinkRequested');
      ctx.emit({ type: 'llmDelta', sessionId: ctx.sessionId, timestamp: Date.now(), text: hint });
      ctx.onSentence?.(hint);
      return hint;
    }
    if (buffer.trim()) emitSentence(buffer);
    return full;
  };
}
