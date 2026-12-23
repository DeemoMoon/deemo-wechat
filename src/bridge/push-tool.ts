import { Type } from 'typebox';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { errorMessage } from '../util.ts';
import { pushText } from './push.ts';

const parameters = Type.Object({
  text: Type.String({ description: '要发送给 Owner 的微信文本内容' }),
});

export interface WechatSendToolOptions {
  stateDir: string | (() => string);
  now?: () => number;
  log?: (message: string) => void;
}

export function createWechatSendTool(
  options: WechatSendToolOptions,
): ToolDefinition<typeof parameters, { ownerUserId?: string; chunks?: number; error?: string }> {
  return {
    name: 'wechat_send',
    label: 'WeChat Send',
    description:
      '通过微信向 Owner 发送一条 Push 消息。仅当最近 24 小时内收到过 Owner 的微信消息（Context Token 仍有效）时可用。',
    parameters,
    async execute(_toolCallId, params, signal) {
      try {
        const stateDir = typeof options.stateDir === 'function' ? options.stateDir() : options.stateDir;
        const result = await pushText({
          stateDir,
          text: params.text,
          now: options.now,
          log: options.log,
          signal,
        });
        return {
          content: [{ type: 'text', text: `已通过微信发送（${result.chunks} 段）` }],
          details: { ownerUserId: result.ownerUserId, chunks: result.chunks },
        };
      } catch (error) {
        const message = errorMessage(error);
        options.log?.(`发出 Push 失败：${message}`);
        return {
          content: [{ type: 'text', text: `微信发送失败：${message}` }],
          details: { error: message },
          isError: true,
        };
      }
    },
  };
}
