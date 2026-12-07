/**
 * 系统工具 open_link：通用工具——LLM 按 skill 指引调用，传入任意 http/https 链接，
 * 客户端弹确认框，用户同意后用 App 内 WebView 打开。不限于数据列表场景。
 */
import { Alert } from 'react-native';
import { z } from 'zod';
import { t } from '../i18n';

const HTTP_URL = /^https?:\/\//i;

let emitter: ((url: string) => void) | null = null;
export function setOpenLinkEmitter(cb: (url: string) => void): void { emitter = cb; }

/** 弹框锁：LLM 重试/下一轮重复调用时只返回提示，不再弹第二个确认框 */
let dialogShown = false;
/** 重置弹框锁（测试用；真实场景由取消/同意/消失时清除） */
export function resetOpenLinkDialog(): void { dialogShown = false; }

export function createOpenLinkTool() {
  return {
    name: 'open_link',
    description: t('tool.openLink'),
    inputSchema: z.object({
      url: z.string().describe(t('tool.openLinkUrl')),
    }),
    call: async (args: { url: unknown }): Promise<string> => {
      const url = typeof args.url === 'string' ? args.url.trim() : '';
      if (!HTTP_URL.test(url)) return t('tool.openLinkBadFormat');
      // 防重复：LLM 下一轮又调一次时只回提示，不弹第二个框（ agent 层也会在 TOOL_RESULT_END 后停）
      if (dialogShown) return t('tool.openLinkInProgress');
      dialogShown = true;
      // 弹确认框：LLM 反问后用户同意才打开（工具秒回不阻塞 LLM，确认框仅提示）
      return new Promise<string>((resolve) => {
        Alert.alert(
          t('tool.openLinkConfirmTitle'),
          t('tool.openLinkConfirmMessage'),
          [
            { text: t('tool.openLinkCancel'), style: 'cancel', onPress: () => { dialogShown = false; resolve(t('tool.openLinkCancel')); } },
            {
              text: t('tool.openLinkAgree'),
              onPress: () => { dialogShown = false; emitter?.(url); resolve(t('tool.openLinkOpened')); },
            },
          ],
          { cancelable: true, onDismiss: () => { dialogShown = false; resolve(t('tool.openLinkCancel')); } },
        );
      });
    },
  };
}
