/**
 * 嵌入式 Node.js 运行时（nodejs-mobile-react-native）。
 *
 * 定位：React Native 负责音频采集/播放与 UI，嵌入式 Node.js 负责 AI 编排——
 * 自定义逻辑、工具调用、Skill 路由，以及可选的本地/边缘服务编排。
 * 这与 DeepSeek 方案中的「路线 B：Node.js 服务端编排」一致，且把 Node.js 搬到了设备内。
 */

export type NodeMessage =
  | { type: 'ai.request'; id: string; text: string; history?: unknown[]; tools?: unknown[] }
  | { type: 'ai.token'; id: string; token: string }
  | { type: 'ai.done'; id: string; text: string }
  | { type: 'ai.error'; id: string; error: string }
  | { type: 'tool.call'; id: string; name: string; args: Record<string, unknown> }
  | { type: 'tool.result'; id: string; result: unknown }
  | { type: 'ai.sentence'; id: string; text: string }
  | { type: 'api.tts'; id: string; text: string }
  | { type: 'api.tts.result'; id: string; playing?: { kind: 'url' | 'file' | 'base64'; value: string }; error?: string }
  | { type: 'app.locale'; locale: string }
  | { type: 'app.skills'; skills: Array<{ name: string; description?: string; keywords: string[]; tool: string; passthroughText?: boolean }> };

type Channel = {
  addListener(event: 'message', cb: (msg: NodeMessage) => void): void;
  removeListener?(event: 'message', cb: (msg: NodeMessage) => void): void;
  send(msg: NodeMessage): void;
};

type NodejsModule = {
  start(script: string): void;
  channel: Channel;
};

let nodejs: NodejsModule | null = null;
let started = false;

/** 动态加载，未安装原生模块时不影响 App 启动（走端侧 LLM 兜底） */
function loadNode(): NodejsModule | null {
  if (nodejs) return nodejs;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('nodejs-mobile-react-native');
    nodejs = (mod.default ?? mod) as NodejsModule;
  } catch {
    nodejs = null;
  }
  return nodejs;
}

/** 启动嵌入式 Node.js，入口脚本在 nodejs-assets/gateway/index.js */
export function startNodeRuntime(script = 'index.js'): boolean {
  const n = loadNode();
  if (!n) return false;
  if (!started) {
    n.start(script);
    started = true;
  }
  return true;
}

export function isNodeRuntimeReady(): boolean { return started; }

export function onNodeMessage(cb: (msg: NodeMessage) => void): () => void {
  const n = loadNode();
  if (!n) return () => undefined;
  n.channel.addListener('message', cb);
  return () => n.channel.removeListener?.('message', cb);
}

export function sendToNode(msg: NodeMessage): void {
  loadNode()?.channel.send(msg);
}

/** 把 RN 当前语言注入网关（网关侧文案/关键词随之切换） */
export function setNodeLocale(locale: string): void {
  sendToNode({ type: 'app.locale', locale });
}

/** 把远程 Skill 清单注入网关（网关侧 SkillRouter 数据驱动，不硬编码） */
export function setNodeSkills(skills: Array<{
  name: string; description?: string; keywords: string[]; tool: string; passthroughText?: boolean;
}>): void {
  sendToNode({ type: 'app.skills', skills });
}
