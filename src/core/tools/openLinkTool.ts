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
      // 弹确认框：LLM 反问后用户同意才打开（工具秒回不阻塞 LLM，确认框仅提示）
      return new Promise<string>((resolve) => {
        Alert.alert(
          t('tool.openLinkConfirmTitle'),
          t('tool.openLinkConfirmMessage'),
          [
            { text: t('tool.openLinkCancel'), style: 'cancel', onPress: () => resolve(t('tool.openLinkCancel')) },
            {
              text: t('tool.openLinkAgree'),
              onPress: () => { emitter?.(url); resolve(t('tool.openLinkOpened')); },
            },
          ],
          { cancelable: true, onDismiss: () => resolve(t('tool.openLinkCancel')) },
        );
      });
    },
  };
}
