import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { Type } from 'typebox';
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { createWechatSendTool } from '../bridge/push-tool.ts';
import { login } from '../ilink/login.ts';
import { createFileLogger, type FileLogger } from '../log.ts';
import { removePrivateJson } from '../state/private-json.ts';
import { defaultStateDir, loadCredentials } from '../state/token-store.ts';
import { errorMessage } from '../util.ts';
import { WechatChannel, type ChannelStatus } from './channel.ts';
import { SessionBridge } from './session-bridge.ts';
import { createSessionFile, formatSessionList, listSessions, resolveSession, type SessionInfo } from './sessions.ts';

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
  private readonly onDismiss: () => void;
  constructor(lines: string[], onDismiss: () => void) {
    this.lines = lines;
    this.onDismiss = onDismiss;
  }
  handleInput(data: string): void {
    if (data === '\u001b' || data === '\r' || data === '\n') this.onDismiss();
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
  let channelGeneration = 0;
  let startTask: Promise<void> | undefined;
  let disposed = false;
  let status: ChannelStatus = { active: false, detail: '未激活' };
  let busy = false;
  let lastAssistantText: string | undefined;
  let pendingInjectionText: string | undefined;
  let activeRunIsChannel = false;
  let activeCtx: ExtensionContext | undefined;
  let loginInProgress = false;
  let loginAbort: AbortController | undefined;
  const sessionBridge = new SessionBridge();

  const notify = (message: string, type: 'info' | 'warning' | 'error' = 'info') => {
    activeCtx?.ui.notify(message, type);
  };

  const sessionLabel = (session: SessionInfo): string =>
    session.name ? `${session.id.slice(0, 8)}（${session.name}）` : session.id.slice(0, 8);

  const expandHome = (value: string): string =>
    value === '~' ? homedir() : value.startsWith('~/') ? join(homedir(), value.slice(2)) : value;

  const stopChannel = async (): Promise<void> => {
    channelGeneration += 1;
    const current = channel;
    channel = undefined;
    const pendingStart = startTask;
    if (pendingStart) await pendingStart.catch(() => {});
    if (current) await current.stop();
  };

  const startChannel = async (ctx: ExtensionContext): Promise<void> => {
    activeCtx = ctx;
    if (startTask) await startTask.catch(() => {});
    if (channel?.status().active) {
      ctx.ui.notify(`微信通道已连接（Owner: ${status.ownerUserId ?? '待认领'}）`, 'info');
      return;
    }
    if (channel) {
      await stopChannel();
      channelGeneration += 1;
    }
    const credentials = loadCredentials(stateDir);
    if (!credentials) {
      ctx.ui.notify('尚未登录：先运行 /wechat-login 扫码绑定', 'warning');
      return;
    }
    const generation = channelGeneration;
    const next = new WechatChannel({
      baseUrl: credentials.baseUrl,
      botToken: credentials.botToken,
      stateDir,
      log,
      host: {
        isBusy: () => busy,
        injectInbound: (text) => {
          lastAssistantText = undefined;
          pendingInjectionText = text;
          busy = true;
          try {
            pi.sendUserMessage(text, { deliverAs: 'followUp' });
          } catch (error) {
            busy = false;
            pendingInjectionText = undefined;
            throw error;
          }
        },
      },
      onStatus: (nextStatus) => {
        status = nextStatus;
        if (!nextStatus.active && nextStatus.detail.startsWith('错误')) {
          notify(nextStatus.detail, 'error');
        }
      },
    });
    let task: Promise<void> | undefined;
    task = (async () => {
      try {
        await next.start();
        if (generation !== channelGeneration || disposed) {
          await next.stop();
          return;
        }
        channel = next;
        log('扩展已接管微信通道');
      } catch (error) {
        const message = errorMessage(error);
        notify(`微信通道启动失败：${message}`, 'warning');
        log(`微信通道启动失败：${message}`);
      } finally {
        if (startTask === task) startTask = undefined;
      }
    })();
    startTask = task;
    await task;
  };

  const runLogin = async (ctx: ExtensionCommandContext) => {
    if (loginInProgress) throw new Error('登录已在进行中');
    loginInProgress = true;
    activeCtx = ctx;
    const abort = new AbortController();
    loginAbort = abort;
    let closeOverlay: (() => void) | undefined;
    let overlayDone: Promise<unknown> | undefined;
    try {
      const loginPromise = login({
        baseUrl: process.env.WECHAT_ILINK_BASE_URL ?? DEFAULT_BASE_URL,
        stateDir,
        log,
        signal: abort.signal,
        displayQr: (content) => {
          const lines = renderQrLines(content);
          if (ctx.hasUI) {
            overlayDone = ctx.ui.custom<void>(
              (_tui, _theme, _kb, done) => {
                closeOverlay = () => done(undefined);
                return new QrOverlay([...lines, '', '扫码确认后自动关闭（Esc 取消）'], () => {
                  abort.abort();
                  done(undefined);
                });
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
        await overlayDone?.catch((error) => log(`关闭二维码浮层失败：${errorMessage(error)}`));
      }
    } finally {
      if (loginAbort === abort) loginAbort = undefined;
      loginInProgress = false;
    }
  };

  pi.registerCommand('wechat-login', {
    description: '扫码登录微信 iLink Bot，并把当前 Pi 会话绑定为微信会话',
    handler: async (_args, ctx) => {
      activeCtx = ctx;
      if (channel?.status().active) {
        ctx.ui.notify(`微信通道已连接（Owner: ${status.ownerUserId ?? '待认领'}）`, 'info');
        return;
      }
      const existing = loadCredentials(stateDir);
      const needsRelogin = Boolean(existing) && !status.active && status.detail.startsWith('错误');
      if (!existing || needsRelogin) {
        try {
          ctx.ui.notify('正在获取登录二维码…', 'info');
          await runLogin(ctx);
        } catch (error) {
          ctx.ui.notify(`登录失败：${errorMessage(error)}`, 'error');
          return;
        }
      }
      await startChannel(ctx);
      if (channel?.status().active) {
        ctx.ui.notify('微信已绑定：之后的微信消息会进入当前 Pi 会话；当前会话的回复会发回微信', 'info');
      }
    },
  });

  pi.registerCommand('wechat-logout', {
    description: '断开微信通道并删除本机 Bot 凭证与状态',
    handler: async (_args, ctx) => {
      loginAbort?.abort();
      await stopChannel();
      sessionBridge.clear();
      for (const name of ['token.json', 'state.json', 'config.json']) {
        removePrivateJson(stateDir, name);
      }
      ctx.ui.notify('微信通道已断开，本机凭证与状态已清除；下次需要重新 /wechat-login 扫码', 'info');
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

  pi.registerTool(createWechatSendTool({ stateDir, log }));

  pi.registerTool({
    name: 'list_sessions',
    label: 'List Sessions',
    description: '列出可切换的 Pi 会话（id、名称、工作目录）；用于查看历史会话并挑选要切换的目标。',
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
      const sessions = await listSessions({ onWarn: log });
      const current = ctx?.sessionManager?.getSessionFile?.();
      return { content: [{ type: 'text', text: formatSessionList(sessions, current) }], details: {} };
    },
  });

  pi.registerTool({
    name: 'create_session',
    label: 'Create Session',
    description:
      '新建一个 Pi 会话并安排在本轮结束后切换过去。cwd 为新会话的工作目录（默认当前会话 cwd；须为已存在的目录），name 为可选会话名称。',
    parameters: Type.Object({
      cwd: Type.Optional(Type.String({ description: '新会话的工作目录（绝对路径或 ~/…），默认当前 cwd' })),
      name: Type.Optional(Type.String({ description: '可选的会话名称' })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        const targetCwd = params.cwd ? resolve(ctx.cwd, expandHome(params.cwd)) : ctx.cwd;
        const session = await createSessionFile({ cwd: targetCwd, name: params.name });
        sessionBridge.schedule(session);
        return {
          content: [
            {
              type: 'text',
              text: `已创建会话 ${sessionLabel(session)}，cwd=${session.cwd}；本轮结束后自动切换过去。`,
            },
          ],
          details: { sessionId: session.id, path: session.path, cwd: session.cwd },
        };
      } catch (error) {
        const message = errorMessage(error);
        return { content: [{ type: 'text', text: `创建会话失败：${message}` }], details: { error: message }, isError: true };
      }
    },
  });

  pi.registerTool({
    name: 'switch_session',
    label: 'Switch Session',
    description: '切换到指定的 Pi 会话并安排在本轮结束后执行。参数 session 可为会话 id、id 前缀、会话名称或 .jsonl 路径。',
    parameters: Type.Object({
      session: Type.String({ description: '会话 id、id 前缀、会话名称或 .jsonl 路径' }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      const session = await resolveSession(params.session, await listSessions({ limit: 1000, onWarn: log }), log);
      if (!session) {
        return {
          content: [{ type: 'text', text: `找不到会话：${params.session}。可先调用 list_sessions 查看。` }],
          details: { error: 'not found' },
          isError: true,
        };
      }
      sessionBridge.schedule(session);
      return {
        content: [
          {
            type: 'text',
            text: `已安排在本轮结束后切换到会话 ${sessionLabel(session)}（cwd=${session.cwd}）。`,
          },
        ],
        details: { sessionId: session.id, path: session.path },
      };
    },
  });

  pi.registerCommand('wechat-session', {
    description: '会话管理：list | switch <id|名称|路径>（也供会话工具桥接自动切换）',
    handler: async (args, ctx) => {
      const trimmed = args.trim();
      if (!trimmed || trimmed === 'list') {
        ctx.ui.notify(formatSessionList(await listSessions({ onWarn: log }), ctx.sessionManager.getSessionFile()), 'info');
        return;
      }
      if (trimmed.startsWith('apply ')) {
        const token = trimmed.slice('apply '.length).trim();
        const session = sessionBridge.take(token);
        if (!session) {
          ctx.ui.notify('待切换的会话请求已失效', 'warning');
          return;
        }
        try {
          await ctx.switchSession(session.path, {
            withSession: async (next) => {
              next.ui.notify(`已切换到会话：${sessionLabel(session)}（cwd=${session.cwd}）`, 'info');
            },
          });
        } catch (error) {
          ctx.ui.notify(`切换会话失败：${errorMessage(error)}`, 'error');
        }
        return;
      }
      if (trimmed.startsWith('switch ')) {
        const query = trimmed.slice('switch '.length).trim();
        const session = await resolveSession(query, await listSessions({ limit: 1000, onWarn: log }), log);
        if (!session) {
          ctx.ui.notify(`找不到会话：${query}`, 'warning');
          return;
        }
        await ctx.switchSession(session.path, {
          withSession: async (next) => {
            next.ui.notify(`已切换到会话：${sessionLabel(session)}`, 'info');
          },
        });
        return;
      }
      ctx.ui.notify('用法：/wechat-session list | switch <id|名称|路径>', 'info');
    },
  });

  pi.on('session_start', async (_event, ctx) => {
    activeCtx = ctx;
    disposed = false;
    busy = false;
    lastAssistantText = undefined;
    pendingInjectionText = undefined;
    activeRunIsChannel = false;
    sessionBridge.clear();
    channelGeneration += 1;
    if (ctx.mode === 'tui' && loadCredentials(stateDir)) {
      await startChannel(ctx);
    }
  });

  pi.on('session_shutdown', async () => {
    disposed = true;
    loginAbort?.abort();
    sessionBridge.clear();
    pendingInjectionText = undefined;
    activeRunIsChannel = false;
    await stopChannel();
    await fileLog?.flush().catch((error) => console.error(`[wechat-ilink] 刷新日志失败：${errorMessage(error)}`));
  });

  pi.on('before_agent_start', async (event) => {
    lastAssistantText = undefined;
    const isChannelRun = event.messageType === 'user' && pendingInjectionText !== undefined && event.prompt === pendingInjectionText;
    if (isChannelRun) pendingInjectionText = undefined;
    activeRunIsChannel = isChannelRun;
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
    const wasChannelRun = activeRunIsChannel;
    activeRunIsChannel = false;
    if (wasChannelRun) await channel?.onAgentSettled(text);
    else channel?.onHostIdle();
    const token = sessionBridge.nextDispatchToken;
    if (token) {
      sessionBridge.markDispatched(token);
      pi.sendUserMessage(`/wechat-session apply ${token}`, { expandPromptTemplates: true });
    }
  });
}
