import { Type } from 'typebox';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { errorMessage } from '../util.ts';
import { pushText } from './push.ts';

const parameters = Type.Object({
  text: Type.String({ description: 'Text to send' }),
});

export interface WechatSendToolOptions {
  stateDir: () => string;
  now?: () => number;
  log?: (message: string) => void;
}

export function createWechatSendTool(
  options: WechatSendToolOptions,
): ToolDefinition<typeof parameters, { ownerUserId?: string; chunks?: number; error?: string }> {
  return {
    name: 'wechat_send',
    label: 'WeChat Send',
    description: 'Send a WeChat Push to the Owner',
    parameters,
    async execute(_toolCallId, params, signal) {
      try {
        const result = await pushText({
          stateDir: options.stateDir(),
          text: params.text,
          now: options.now,
          log: options.log,
          signal,
        });
        return {
          content: [{ type: 'text', text: `Sent via WeChat (${result.chunks} chunks)` }],
          details: { ownerUserId: result.ownerUserId, chunks: result.chunks },
        };
      } catch (error) {
        const message = errorMessage(error);
        options.log?.(`发出 Push 失败：${message}`);
        return {
          content: [{ type: 'text', text: `WeChat send failed: ${message}` }],
          details: { error: message },
          isError: true,
        };
      }
    },
  };
}
