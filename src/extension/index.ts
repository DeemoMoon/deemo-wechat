import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { Type } from 'typebox';
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { PushError, pushText } from '../bridge/push.ts';
import { createWechatSendTool } from '../bridge/push-tool.ts';
import { login } from '../ilink/login.ts';
import { createFileLogger, logFileForStateDir, type FileLogger } from '../log.ts';
import { removePrivateJson } from '../state/private-json.ts';
import { loadState } from '../state/state-store.ts';
import { cleanupLegacyState, resolveStateDir } from '../state/state-dir.ts';
import { loadCredentials } from '../state/token-store.ts';
import { errorMessage } from '../util.ts';
import { WechatChannel, type ChannelStatus } from './channel.ts';
import { PANEL_WIDTH, WechatPanel, type PanelPhase, type WechatPanelActions, type WechatPanelState } from './panel.ts';
import { startControlServer, type ControlServer } from './control-server.ts';
import { SessionBridge } from './session-bridge.ts';
import { createSessionFile, formatSessionChangePush, formatSessionList, listSessions, resolveSession, type SessionInfo } from './sessions.ts';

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

export default function wechatIlinkExtension(pi: ExtensionAPI) {
  let stateDir = resolveStateDir();
  let fileLog: FileLogger | undefined;
  const log = (message: string) => {
    const logFile = logFileForStateDir(stateDir);
    if (fileLog && fileLog.path !== logFile) {
      const previous = fileLog;
      fileLog = undefined;
      void previous.flush().catch((error) => console.error(`[wechat-ilink] 刷新日志失败：${errorMessage(error)}`));
    }
    fileLog ??= createFileLogger(logFile);
    fileLog(message);
  };

  let channel: WechatChannel | undefined;
  let channelGeneration = 0;
  let startTask: Promise<boolean> | undefined;
  let lastStartError: string | undefined;
  let disposed = false;
  let status: ChannelStatus = { active: false, detail: '未激活' };
  let busy = false;
  let lastAssistantText: string | undefined;
  let pendingInjectionText: string | undefined;
  let activeRunIsChannel = false;
  let activeCtx: ExtensionContext | undefined;
  let loginSeq = 0;
  let loginAbort: AbortController | undefined;
  let panelView: WechatPanel | undefined;
  let panelState: WechatPanelState | undefined;
  let panelRefreshTimer: ReturnType<typeof setInterval> | undefined;
  let closePanelOverlay: (() => void) | undefined;
  let controlServer: ControlServer | undefined;
  const sessionBridge = new SessionBridge();

  const notify = (message: string, type: 'info' | 'warning' | 'error' = 'info') => {
    activeCtx?.ui.notify(message, type);
  };

  const sessionLabel = (session: SessionInfo): string =>
    session.name ? `${session.id.slice(0, 8)}（${session.name}）` : session.id.slice(0, 8);

  const safeUiNotify = (
    ctx: ExtensionContext,
    message: string,
    type: 'info' | 'warning' | 'error' = 'info',
  ): void => {
    try {
      ctx.ui.notify(message, type);
    } catch (error) {
      log(`界面通知失败：${errorMessage(error)}`);
    }
  };

  const pushSessionOutcome = async (text: string, sessionRef: string): Promise<void> => {
    try {
      if (channel?.status().active) {
        await channel.sendPush(text);
        return;
      }
      await pushText({ stateDir, text, log });
    } catch (error) {
      log(`发出会话 Push 失败：session=${sessionRef}，长度=${text.length}，${errorMessage(error)}`);
    }
  };

  const switchSessionWithReport = async (
    ctx: ExtensionCommandContext,
    session: SessionInfo,
    options: { shouldPush: boolean; successNotice: string },
  ): Promise<void> => {
    const sessionRef = session.id.slice(0, 8);
    try {
      const result = await ctx.switchSession(session.path, {
        withSession: async (next) => {
          safeUiNotify(next, options.successNotice, 'info');
        },
      });
      if (result.cancelled) {
        const message = '切换会话已取消';
        log(`切换会话已取消：session=${sessionRef}`);
        if (options.shouldPush) await pushSessionOutcome(message, sessionRef);
        safeUiNotify(ctx, message, 'warning');
      }
    } catch (error) {
      const message = errorMessage(error);
      log(`切换会话失败：session=${sessionRef}，${message}`);
      if (options.shouldPush) await pushSessionOutcome(`切换会话失败：${message}`, sessionRef);
      safeUiNotify(ctx, `切换会话失败：${message}`, 'error');
    }
  };

  const expandHome = (value: string): string =>
    value === '~' ? homedir() : value.startsWith('~/') ? join(homedir(), value.slice(2)) : value;

  const stopControlServer = async (): Promise<void> => {
    const server = controlServer;
    controlServer = undefined;
    if (!server) return;
    try {
      await server.close();
    } catch (error) {
      log(`关闭控制接口失败：${errorMessage(error)}`);
    }
  };

  const startControlServerFor = async (target: WechatChannel, generation: number): Promise<void> => {
    if (controlServer) return;
    const socketPath = join(stateDir, 'control.sock');
    try {
      const server = await startControlServer({
        socketPath,
        log,
        send: async (text) => {
          if (channel !== target || !target.status().active) throw new PushError('微信通道未连接');
          return target.sendPush(text);
        },
      });
      if (channel !== target || generation !== channelGeneration || disposed) {
        await server.close().catch((error) => log(`关闭过期控制接口失败：${errorMessage(error)}`));
        return;
      }
      controlServer = server;
    } catch (error) {
      log(`控制接口启动失败：${errorMessage(error)}`);
    }
  };

  const stopChannel = async (): Promise<void> => {
    channelGeneration += 1;
    const current = channel;
    channel = undefined;
    const pendingStart = startTask;
    await stopControlServer();
    if (pendingStart) await pendingStart.catch(() => {});
    if (current) await current.stop();
  };

  const startChannel = async (ctx: ExtensionContext): Promise<boolean> => {
    activeCtx = ctx;
    if (startTask) await startTask.catch(() => false);
    if (channel?.status().active) {
      ctx.ui.notify(`微信通道已连接（Owner: ${status.ownerUserId ?? '待认领'}）`, 'info');
      return true;
    }
    if (channel) {
      await stopChannel();
      channelGeneration += 1;
    }
    const credentials = loadCredentials(stateDir);
    if (!credentials) {
      lastStartError = '尚未登录：运行 /wechat 打开面板扫码绑定';
      ctx.ui.notify(lastStartError, 'warning');
      return false;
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
        if (panelState) {
          panelState.status = nextStatus;
          const phaseLocked =
            panelState.phase === 'confirm-logout' ||
            panelState.phase === 'login' ||
            panelState.phase === 'login-loading';
          if (nextStatus.active) {
            panelState.hasCredentials = true;
            panelState.ownerUserId = nextStatus.ownerUserId ?? panelState.ownerUserId;
            panelState.pushWindow = formatPushWindow(nextStatus.ownerUserId);
            if (!phaseLocked) {
              panelState.phase = 'connected';
              panelState.errorText = undefined;
            }
          } else if (nextStatus.detail.startsWith('错误')) {
            if (!phaseLocked) {
              panelState.phase = 'error';
              panelState.errorText = nextStatus.detail.replace(/^错误：/, '');
            }
          }
          panelView?.requestRender();
        }
        if (!nextStatus.active && nextStatus.detail.startsWith('错误')) {
          void stopControlServer();
          notify(nextStatus.detail, 'error');
        }
      },
    });
    let task: Promise<boolean> | undefined;
    task = (async () => {
      try {
        await next.start();
        if (generation !== channelGeneration || disposed) {
          await next.stop();
          return false;
        }
        channel = next;
        lastStartError = undefined;
        log('扩展已接管微信通道');
        await startControlServerFor(next, generation);
        return true;
      } catch (error) {
        const message = errorMessage(error);
        lastStartError = `微信通道启动失败：${message}`;
        notify(lastStartError, 'warning');
        log(lastStartError);
        return false;
      } finally {
        if (startTask === task) startTask = undefined;
      }
    })();
    startTask = task;
    return await task;
  };

  const clearPanelRefreshTimer = (): void => {
    if (panelRefreshTimer) {
      clearInterval(panelRefreshTimer);
      panelRefreshTimer = undefined;
    }
  };

  const currentSessionLabel = (ctx: ExtensionContext): string => {
    try {
      const manager = ctx.sessionManager;
      const name = typeof (manager as any).getSessionName === 'function' ? (manager as any).getSessionName() : undefined;
      const id = String(typeof manager.getSessionId === 'function' ? manager.getSessionId() : '').slice(0, 8);
      return name ? `${name}（${id || '当前'}）` : id || '当前会话';
    } catch (error) {
      log(`读取当前会话信息失败：${errorMessage(error)}`);
      return '当前会话';
    }
  };

  const formatPushWindow = (owner?: string): string => {
    try {
      const stored = loadState(stateDir);
      const key = owner ?? Object.keys(stored.context_tokens ?? {})[0];
      const record = key ? stored.context_tokens?.[key] : undefined;
      if (!record) return '暂无（先给微信机器人发条消息）';
      const remainingMs = Date.parse(record.updated_at) + 24 * 60 * 60 * 1000 - Date.now();
      if (!Number.isFinite(remainingMs) || remainingMs <= 0) return '已过期（先给微信机器人发条消息）';
      const minutes = Math.max(1, Math.floor(remainingMs / 60000));
      const hours = Math.floor(minutes / 60);
      const rest = minutes % 60;
      return hours > 0 ? `剩余 ${hours} 小时 ${rest} 分` : `剩余 ${rest} 分`;
    } catch (error) {
      log(`读取推送窗口失败：${errorMessage(error)}`);
      return '—';
    }
  };

  const syncPanelPhaseFromStatus = (ctx: ExtensionContext, explicitError?: string): void => {
    if (!panelState) return;
    const creds = loadCredentials(stateDir);
    const current = channel?.status() ?? status;
    panelState.status = current;
    panelState.hasCredentials = Boolean(creds);
    panelState.ownerUserId = current.ownerUserId;
    panelState.pushWindow = formatPushWindow(current.ownerUserId);
    panelState.sessionLabel = currentSessionLabel(ctx);
    panelState.cwd = ctx.cwd;
    if (channel?.status().active) {
      panelState.phase = 'connected';
      panelState.errorText = undefined;
    } else if (explicitError || current.detail.startsWith('错误')) {
      panelState.phase = 'error';
      panelState.errorText = explicitError ?? current.detail.replace(/^错误：/, '');
    } else if (!creds) {
      panelState.phase = 'logged-out';
    } else if (panelState.phase !== 'login' && panelState.phase !== 'login-loading' && panelState.phase !== 'confirm-logout') {
      panelState.phase = 'error';
      panelState.errorText = current.detail && current.detail !== '未激活' ? current.detail : '通道未启动（可能被其他 Pi 实例占用）';
    }
    panelView?.requestRender();
  };

  const beginLogin = async (ctx: ExtensionContext): Promise<void> => {
    const seq = (loginSeq += 1);
    loginAbort?.abort();
    const abort = new AbortController();
    loginAbort = abort;
    lastStartError = undefined;
    clearPanelRefreshTimer();
    if (channel) await stopChannel();
    if (seq !== loginSeq || !panelState) {
      if (loginAbort === abort) loginAbort = undefined;
      return;
    }
    panelState.phase = 'login-loading';
    panelState.qrLines = undefined;
    panelState.loginError = undefined;
    panelState.loginStartedAt = undefined;
    panelState.errorText = undefined;
    panelView?.requestRender();
    panelRefreshTimer = setInterval(() => {
      if (panelState?.phase === 'login') panelView?.requestRender();
    }, 1000);
    panelRefreshTimer.unref?.();
    try {
      await login({
        baseUrl: process.env.WECHAT_ILINK_BASE_URL ?? DEFAULT_BASE_URL,
        stateDir,
        log,
        signal: abort.signal,
        displayQr: (content) => {
          if (seq !== loginSeq || !panelState) return;
          panelState.qrLines = renderQrLines(content);
          panelState.phase = 'login';
          panelState.loginStartedAt = Date.now();
          panelState.loginError = undefined;
          panelView?.requestRender();
        },
      });
      if (seq !== loginSeq || !panelState) return;
      // Successful login is a fresh binding: drop old Owner/state before starting the channel.
      removePrivateJson(stateDir, 'config.json');
      removePrivateJson(stateDir, 'state.json');
      const started = await startChannel(ctx);
      if (seq !== loginSeq || !panelState) return;
      if (started) syncPanelPhaseFromStatus(ctx);
      else {
        panelState.phase = 'error';
        panelState.errorText = lastStartError ?? '微信通道启动失败';
        panelState.status = channel?.status() ?? status;
        panelView?.requestRender();
      }
    } catch (error) {
      if (seq !== loginSeq || abort.signal.aborted || !panelState) return;
      panelState.phase = 'login';
      panelState.loginError = errorMessage(error);
      panelView?.requestRender();
    } finally {
      if (loginAbort === abort) loginAbort = undefined;
      if (seq === loginSeq) clearPanelRefreshTimer();
    }
  };

  const doLogout = async (ctx: ExtensionContext): Promise<void> => {
    loginSeq += 1;
    loginAbort?.abort();
    loginAbort = undefined;
    clearPanelRefreshTimer();
    await stopChannel();
    sessionBridge.clear();
    for (const name of ['token.json', 'state.json', 'config.json']) {
      removePrivateJson(stateDir, name);
    }
    status = { active: false, detail: '未登录' };
    if (panelState) {
      panelState.phase = 'logged-out';
      panelState.hasCredentials = false;
      panelState.qrLines = undefined;
      panelState.loginError = undefined;
      panelState.errorText = undefined;
      panelState.ownerUserId = undefined;
      panelState.pushWindow = undefined;
      panelState.previousPhase = undefined;
      panelState.status = status;
      panelView?.requestRender();
    }
    log('已退出登录并清除本机凭证与状态');
  };

  const openWechatPanel = async (ctx: ExtensionContext): Promise<void> => {
    activeCtx = ctx;
    if (ctx.mode !== 'tui' || !ctx.hasUI) {
      const current = channel?.status() ?? status;
      ctx.ui.notify(`微信：${current.active ? '已连接' : current.detail}（Owner: ${current.ownerUserId ?? '待认领'}）`, 'info');
      return;
    }
    if (panelView) return;
    const currentStatus = channel?.status() ?? status;
    const initialPhase: PanelPhase = currentStatus.active
      ? 'connected'
      : currentStatus.detail.startsWith('错误')
        ? 'error'
        : 'logged-out';
    const state: WechatPanelState = {
      phase: initialPhase,
      status: currentStatus,
      hasCredentials: Boolean(loadCredentials(stateDir)),
      ownerUserId: currentStatus.ownerUserId,
      pushWindow: currentStatus.active ? formatPushWindow(currentStatus.ownerUserId) : undefined,
      errorText: currentStatus.detail.startsWith('错误') ? currentStatus.detail.replace(/^错误：/, '') : undefined,
      sessionLabel: currentSessionLabel(ctx),
      cwd: ctx.cwd,
    };
    panelState = state;
    const actions: WechatPanelActions = {
      login: () => {
        void beginLogin(ctx).catch((error) => {
          log(`登录流程失败：${errorMessage(error)}`);
          if (!panelState) return;
          panelState.phase = 'error';
          panelState.errorText = errorMessage(error);
          panelView?.requestRender();
        });
      },
      refresh: () => {
        void (async () => {
          if (!panelState) return;
          const creds = loadCredentials(stateDir);
          let startError: string | undefined;
          if (creds && !channel?.status().active && !loginAbort) {
            if (!(await startChannel(ctx))) startError = lastStartError ?? '微信通道启动失败';
          }
          syncPanelPhaseFromStatus(ctx, startError);
        })().catch((error) => {
          log(`刷新面板状态失败：${errorMessage(error)}`);
          if (!panelState) return;
          panelState.phase = 'error';
          panelState.errorText = errorMessage(error);
          panelView?.requestRender();
        });
      },
      askLogout: () => {
        if (!panelState) return;
        if (!loadCredentials(stateDir) && !channel) return;
        panelState.previousPhase = panelState.phase === 'confirm-logout' ? panelState.previousPhase : panelState.phase;
        panelState.phase = 'confirm-logout';
        panelView?.requestRender();
      },
      confirmLogout: () => {
        void doLogout(ctx).catch((error) => {
          log(`退出登录失败：${errorMessage(error)}`);
          if (!panelState) return;
          panelState.phase = 'error';
          panelState.errorText = errorMessage(error);
          panelView?.requestRender();
        });
      },
      cancelConfirm: () => {
        if (!panelState) return;
        panelState.phase = panelState.previousPhase ?? 'connected';
        panelState.previousPhase = undefined;
        panelView?.requestRender();
      },
      close: () => {
        loginSeq += 1;
        loginAbort?.abort();
        loginAbort = undefined;
        clearPanelRefreshTimer();
        closePanelOverlay?.();
      },
    };
    const viewPromise = ctx.ui.custom(
      (tui, theme, _kb, done) => {
        closePanelOverlay = () => done(undefined);
        const view = new WechatPanel(tui, theme, state, actions);
        panelView = view;
        return view;
      },
      {
        overlay: true,
        overlayOptions: () => ({
          width: PANEL_WIDTH,
          maxHeight: 42,
          row: '50%' as const,
          offsetY: -2,
          margin: { top: 1, bottom: 1, left: 1, right: 1 },
        }),
      },
    );
    void (async () => {
      if (!panelState) return;
      const creds = loadCredentials(stateDir);
      if (!creds) {
        await beginLogin(ctx);
        return;
      }
      let startError: string | undefined;
      if (!channel?.status().active) {
        if (!(await startChannel(ctx))) startError = lastStartError ?? '微信通道启动失败';
      }
      syncPanelPhaseFromStatus(ctx, startError);
    })().catch((error) => {
      log(`初始化微信面板失败：${errorMessage(error)}`);
      if (!panelState) return;
      panelState.phase = 'error';
      panelState.errorText = errorMessage(error);
      panelView?.requestRender();
    });
    try {
      await viewPromise;
    } finally {
      closePanelOverlay = undefined;
      panelView = undefined;
      panelState = undefined;
      clearPanelRefreshTimer();
    }
  };

  pi.registerCommand('wechat', {
    description: '打开微信连接面板：扫码登录、连接状态、退出登录',
    handler: async (_args, ctx) => {
      await openWechatPanel(ctx);
    },
  });

  pi.registerTool(createWechatSendTool({ stateDir: () => stateDir, log }));

  pi.registerTool({
    name: 'list_sessions',
    label: 'List Sessions',
    description: 'List switchable Pi sessions (id, name, cwd)',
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
    description: 'Create a Pi session and switch to it after this turn',
    parameters: Type.Object({
      cwd: Type.Optional(
        Type.String({ description: 'New session working directory (defaults to current cwd; must exist; supports ~/...)' }),
      ),
      name: Type.Optional(Type.String({ description: 'Optional session name' })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const shouldPush = activeRunIsChannel || Boolean(channel?.status().active);
      try {
        const targetCwd = params.cwd ? resolve(ctx.cwd, expandHome(params.cwd)) : ctx.cwd;
        const session = await createSessionFile({ cwd: targetCwd, name: params.name });
        sessionBridge.schedule(session, { action: 'create', pushToWechat: shouldPush });
        return {
          content: [
            {
              type: 'text',
              text: `Created session ${sessionLabel(session)} (cwd=${session.cwd}); switching after this turn.`,
            },
          ],
          details: { sessionId: session.id, path: session.path, cwd: session.cwd },
        };
      } catch (error) {
        const message = errorMessage(error);
        if (shouldPush) await pushSessionOutcome(`创建会话失败：${message}`, 'create');
        return { content: [{ type: 'text', text: `Create session failed: ${message}` }], details: { error: message }, isError: true };
      }
    },
  });

  pi.registerTool({
    name: 'switch_session',
    label: 'Switch Session',
    description: 'Switch to a Pi session after this turn',
    parameters: Type.Object({
      session: Type.String({ description: 'Session id, id prefix, name, or .jsonl path' }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      const shouldPush = activeRunIsChannel || Boolean(channel?.status().active);
      const session = await resolveSession(params.session, await listSessions({ limit: 1000, onWarn: log }), log);
      if (!session) {
        const message = `Session not found: ${params.session}`;
        if (shouldPush) await pushSessionOutcome(`切换会话失败：${message}`, 'lookup');
        return {
          content: [{ type: 'text', text: `${message}.` }],
          details: { error: 'not found' },
          isError: true,
        };
      }
      sessionBridge.schedule(session, { action: 'switch', pushToWechat: shouldPush });
      return {
        content: [
          {
            type: 'text',
            text: `Scheduled switch to session ${sessionLabel(session)} (cwd=${session.cwd}) after this turn.`,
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
        const entry = sessionBridge.takeEntry(token);
        if (!entry) {
          const message = '待切换的会话请求已失效';
          if (channel?.status().active) await pushSessionOutcome(`切换会话失败：${message}`, 'apply');
          safeUiNotify(ctx, message, 'warning');
          return;
        }
        const { session, action } = entry;
        const shouldPush = entry.pushToWechat && Boolean(channel?.status().active);
        const label = sessionLabel(session);
        const successNotice = action === 'create'
          ? `已创建并切换到会话：${label}（工作目录：${session.cwd}）`
          : `已切换到会话：${label}（工作目录：${session.cwd}）`;
        await switchSessionWithReport(ctx, session, { shouldPush, successNotice });
        return;
      }
      if (trimmed.startsWith('switch ')) {
        const query = trimmed.slice('switch '.length).trim();
        const session = await resolveSession(query, await listSessions({ limit: 1000, onWarn: log }), log);
        if (!session) {
          const message = `找不到会话：${query}`;
          if (channel?.status().active) await pushSessionOutcome(`切换会话失败：${message}`, 'lookup');
          safeUiNotify(ctx, message, 'warning');
          return;
        }
        const shouldPush = Boolean(channel?.status().active);
        const successNotice = `已切换到会话：${sessionLabel(session)}（工作目录：${session.cwd}）`;
        await switchSessionWithReport(ctx, session, { shouldPush, successNotice });
        return;
      }
      ctx.ui.notify('用法：/wechat-session list | switch <id|名称|路径>', 'info');
    },
  });

  pi.on('session_start', async (event, ctx) => {
    const nextStateDir = resolveStateDir(ctx.cwd);
    if (nextStateDir !== stateDir) {
      if (channel) await stopChannel();
      await stopControlServer();
      stateDir = nextStateDir;
    }
    if (!process.env.WECHAT_ILINK_STATE_DIR?.trim()) {
      const removed = cleanupLegacyState(undefined, log);
      if (removed.length > 0) log(`已清理旧版状态文件：${removed.join(', ')}`);
    }
    activeCtx = ctx;
    disposed = false;
    busy = false;
    lastAssistantText = undefined;
    pendingInjectionText = undefined;
    activeRunIsChannel = false;
    sessionBridge.clear();
    channelGeneration += 1;
    if (ctx.mode === 'tui' && loadCredentials(stateDir)) {
      const started = await startChannel(ctx);
      if (
        started &&
        (event.reason === 'new' || event.reason === 'resume' || event.reason === 'fork')
      ) {
        const label = currentSessionLabel(ctx);
        await pushSessionOutcome(formatSessionChangePush(event.reason, label, ctx.cwd), label);
      }
    }
  });

  pi.on('session_shutdown', async () => {
    disposed = true;
    loginSeq += 1;
    loginAbort?.abort();
    loginAbort = undefined;
    clearPanelRefreshTimer();
    const closeOverlay = closePanelOverlay;
    closePanelOverlay = undefined;
    panelView = undefined;
    panelState = undefined;
    try {
      closeOverlay?.();
    } catch (error) {
      console.error(`[wechat-ilink] 关闭面板失败：${errorMessage(error)}`);
    }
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
