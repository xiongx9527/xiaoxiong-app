/**
 * 本地工具箱（定位 + 时间）：参照 app-product 的 createToolkit 设计，用 AgentScope Toolkit 注册。
 * 工具在 RN 本地执行、数据取自设备；远程 MCP/skill 后续再接。
 */
import { Toolkit } from '@agentscope-ai/agentscope/tool';
import type { Tool } from '@agentscope-ai/agentscope/tool';
import { createCurrentLocationTool, createReverseGeocodeTool } from './locationTool';
import { createCurrentTimeTool } from './timeTool';
import { createShowDataReportTool } from './dataReportTool';
import { createShowDataListTool } from './dataListTool';
import { createOpenLinkTool } from './openLinkTool';
import { createReadSkillTool } from './skillTool';
import { createOAuthLoginTool } from '../auth/oauthFlow';
import { config } from '../../config';

export { createCurrentLocationTool, createReverseGeocodeTool, LOCATION_TOOL_NAME, REVERSE_GEOCODE_TOOL_NAME } from './locationTool';
export { createCurrentTimeTool, TIME_TOOL_NAME } from './timeTool';
export { createReadSkillTool, READ_SKILL_TOOL_NAME } from './skillTool';

/** 创建当前会话可用的本地工具箱；builtins 配置可分别关闭定位/时间。 */
export function createLocalToolkit(
  builtins?: { location?: boolean; time?: boolean },
  getContext?: () => { question: string; turnId: number },
): Toolkit {
  const tools: Tool[] = [];
  if (builtins?.location !== false) {
    tools.push(createCurrentLocationTool() as unknown as Tool);   // 经纬度（天气/附近用）
    tools.push(createReverseGeocodeTool() as unknown as Tool);    // 经纬度→地名（「我在哪」用）
  }
  if (builtins?.time !== false) tools.push(createCurrentTimeTool() as unknown as Tool);
  // 系统工具：skill 驱动展示（始终注册，不受 builtins 开关控制）
  // - show_data_report：问数报表，光球下方表格/图表
  // - show_data_list：列表数据（好价等），侧边浮层，条目可打开/复制链接，title 由 skill 动态传入
  tools.push(createShowDataReportTool() as unknown as Tool);
  tools.push(createShowDataListTool() as unknown as Tool);
  tools.push(createOpenLinkTool() as unknown as Tool); // 通用打开链接（弹确认框）
  // 系统工具：OAuth 登录（问数等工具需要用户授权时调用）
  tools.push(createOAuthLoginTool(getContext) as unknown as Tool);
  // 远程 skill 正文读取：本地意图匹配未命中时由 LLM 自行读正文（未配置 skill 服务则不注册）
  if (config.remoteSkills) tools.push(createReadSkillTool() as unknown as Tool);
  return new Toolkit({ tools });
}
