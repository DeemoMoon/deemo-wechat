import { createRequire } from 'node:module';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { createWechatSendTool } from '../bridge/push-tool.ts';
import { pushText } from '../bridge/push.ts';
import { login } from '../ilink/login.ts';
import { createFileLogger, type FileLogger } from '../log.ts';
import { defaultStateDir, loadCredentials } from '../state/token-store.ts';
import { WechatChannel, type ChannelStatus } from './channel.ts';

const require = createRequire(import.meta.url);
const qrcodeTerminal = require('qrcode-terminal') as {
  generate(input: string, opts?: { small?: boolean }, callback?: (qr: string) => void): void;
};

const DEFAULT_BASE_URL = 'https://ilinkai.weixin.qq.com';

function renderQrLines(content: string): string[] {
  let rendered = '';
  qrcodeTerminal.generate(content, { small: true }, (qr: string) => {
    rendered = qr;
  });
  return rendered ? rendered.split('\n') : [content];
}

function assistantText(message: { role?: string; content?: unknown }): string | undefined {
  if (message.role !== 'assistant' || !Array.isArray(message.content)) return undefined;
  const text = message.content
    .filter((block: any) => block?.type === 'text' && typeof block.text === 'string')
    .map((block: any) => block.text as string)
    .join('');
  return text.length > 0 ? text : undefined;
}

class QrOverlay {
  focused = false;
  private readonly lines: string[];
  private readonly done: () => void;
  constructor(lines: string[], done: () => void) {
    this.lines = lines;
    this.done = done;
  }
  handleInput(data: string): void {
    if (data === "\u001b" || data === "\r" || data === "\n") this.done();
  }
  render(_width: number): string[] {
    return this.lines;
  }
  invalidate(): void {}
}

export default function wechatIlinkExtension(pi: ExtensionAPI) {
  const stateDir = defaultStateDir();
  let fileLog: FileLogger | undefined;
  const log = (message: string) => {
    fileLog ??= createFileLogger(process.env.WECHAT_ILINK_LOG_FILE ?? join(stateDir, 'wechat-ilink.log'));
    fileLog(message);
  };

  let channel: WechatChannel | undefined;
  let status: ChannelStatus = { active: false, detail: '未激活' };
  let busy = false;
  let lastAssistantText: string | undefined;
  let activeCtx: ExtensionContext | undefined;

  const notify = (message: string, type: 'info' | 'warning' | 'error' = 'info') => {
    activeCtx?.ui.notify(message, type);
  };

  const startChannel = async (ctx: ExtensionContext): Promise<void> => {
    activeCtx = ctx;
    if (channel) {
      ctx.ui.notify(`微信通道已连接（Owner: ${status.ownerUserId ?? '待认领'}）`, 'info');
      return;
    }
    const credentials = loadCredentials(stateDir);
    if (!credentials) {
      ctx.ui.notify('尚未登录：先运行 /wechat-login 扫码绑定', 'warning');
      return;
    }
    const next = new WechatChannel({
      baseUrl: credentials.baseUrl,
      botToken: credentials.botToken,
      stateDir,
      log,
      host: {
        isBusy: () => busy,
        injectInbound: (text) => {
          lastAssistantText = undefined;
          pi.sendUserMessage(text, { deliverAs: 'followUp' });
        },
      },
      onStatus: (nextStatus) => {
        status = nextStatus;
        if (nextStatus.active) ctx.ui.setStatus('wechat-ilink', '微信已连接');
        else ctx.ui.setStatus('wechat-ilink', `微信：${nextStatus.detail}`);
        if (nextStatus.detail.startsWith('错误')) notify(nextStatus.detail, 'error');
      },
    });
    try {
      await next.start();
      channel = next;
      log('扩展已接管微信通道');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      notify(`微信通道启动失败：${message}`, 'warning');
      log(`微信通道启动失败：${message}`);
    }
  };

  const stopChannel = async (): Promise<void> => {
    const current = channel;
    channel = undefined;
    if (!current) return;
    await current.stop();
    log('微信通道已停止');
  };

  const runLogin = async (ctx: ExtensionCommandContext) => {
    activeCtx = ctx;
    let closeOverlay: (() => void) | undefined;
    let overlayDone: Promise<unknown> | undefined;
    const credentials = await (async () => {
      const loginPromise = login({
        baseUrl: process.env.WECHAT_ILINK_BASE_URL ?? DEFAULT_BASE_URL,
        stateDir,
        log,
        displayQr: (content) => {
          const lines = renderQrLines(content);
          if (ctx.hasUI) {
            overlayDone = ctx.ui.custom<void>(
              (_tui, _theme, _kb, done) => {
                closeOverlay = () => done(undefined);
                return new QrOverlay([...lines, '', '扫码确认后自动关闭（Esc 关闭）'], () => done(undefined));
              },
              { overlay: true },
            );
          } else {
            console.error(lines.join('\n'));
          }
        },
      });
      try {
        return await loginPromise;
      } finally {
        closeOverlay?.();
        await overlayDone?.catch(() => {});
      }
    })();
    return credentials;
  };

  pi.registerCommand('wechat-login', {
    description: '扫码登录微信 iLink Bot，并把当前 Pi 会话绑定为微信会话',
    handler: async (_args, ctx) => {
      activeCtx = ctx;
      if (channel) {
        ctx.ui.notify(`微信通道已连接（Owner: ${status.ownerUserId ?? '待认领'}）`, 'info');
        return;
      }
      const existing = loadCredentials(stateDir);
      if (!existing) {
        try {
          ctx.ui.notify('正在获取登录二维码…', 'info');
          await runLogin(ctx);
        } catch (error) {
          ctx.ui.notify(`登录失败：${error instanceof Error ? error.message : String(error)}`, 'error');
          return;
        }
      }
      await startChannel(ctx);
      if (channel) {
        ctx.ui.notify('微信已绑定：之后的微信消息会进入当前 Pi 会话；当前会话的回复会发回微信', 'info');
      }
    },
  });

  pi.registerCommand('wechat-logout', {
    description: '断开微信通道并删除本机 Bot 凭证',
    handler: async (_args, ctx) => {
      await stopChannel();
      rmSync(join(stateDir, 'token.json'), { force: true });
      ctx.ui.setStatus('wechat-ilink', undefined);
      ctx.ui.notify('微信通道已断开，本机凭证已删除；下次需要重新 /wechat-login 扫码', 'info');
    },
  });

  pi.registerCommand('wechat-status', {
    description: '查看微信通道状态',
    handler: async (_args, ctx) => {
      const creds = loadCredentials(stateDir);
      const lines = [
        `状态：${status.active ? '已连接' : status.detail}`,
        `Owner：${status.ownerUserId ?? '待认领'}`,
        `凭证：${creds ? '已保存' : '未登录'}`,
        `状态目录：${stateDir}`,
        `日志：${process.env.WECHAT_ILINK_LOG_FILE ?? join(stateDir, 'wechat-ilink.log')}`,
      ];
      ctx.ui.notify(lines.join('\n'), 'info');
    },
  });

  pi.registerCommand('wechat-send', {
    description: '通过微信 Push 一条文本给 Owner（需在 24h Context Token 窗口内）',
    handler: async (args, ctx) => {
      const text = args.trim();
      if (!text) {
        ctx.ui.notify('用法：/wechat-send 文本内容', 'warning');
        return;
      }
      try {
        const result = await pushText({ stateDir, text, log });
        ctx.ui.notify(`Push 已发送（${result.chunks} 段）`, 'info');
      } catch (error) {
        ctx.ui.notify(`Push 失败：${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    },
  });

  pi.registerTool(createWechatSendTool({ stateDir, log }));

  pi.on('session_start', async (_event, ctx) => {
    activeCtx = ctx;
    busy = false;
    lastAssistantText = undefined;
    if (ctx.mode === 'tui' && loadCredentials(stateDir)) {
      await startChannel(ctx);
    }
  });

  pi.on('session_shutdown', async () => {
    await stopChannel();
  });

  pi.on('agent_start', async () => {
    busy = true;
    channel?.onAgentStart();
  });

  pi.on('message_end', async (event) => {
    const message = event.message as { role?: string; content?: unknown };
    if (message.role === 'assistant') lastAssistantText = assistantText(message);
  });

  pi.on('agent_settled', async () => {
    busy = false;
    const text = lastAssistantText;
    lastAssistantText = undefined;
    await channel?.onAgentSettled(text);
  });
}
