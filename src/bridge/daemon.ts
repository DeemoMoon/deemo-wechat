import {
  ITEM_TYPE_TEXT,
  MESSAGE_TYPE_USER,
  TYPING_STATUS_START,
  TYPING_STATUS_STOP,
  IlinkApiError,
  getConfig,
  getUpdates,
  sendMessage,
  sendTyping,
  type InboundMessage,
  type UpdatesResult,
} from '../ilink/client.ts';
import type { AgentHandle, CreateAgent } from './agent.ts';
import { chunkText } from './chunk.ts';
import { messageFingerprint, rememberFingerprint } from './dedup.ts';
import { createWechatSendTool } from './push-tool.ts';
import { loadConfig, resolveCwd, saveConfig, type BotConfig } from '../state/config-store.ts';
import { ownerSessionDir } from '../state/session-store.ts';
import { acquireLock, releaseLock } from '../state/lock.ts';
import { loadState, saveState, withContextToken } from '../state/state-store.ts';

export interface DaemonOptions {
  baseUrl: string;
  botToken: string;
  stateDir: string;
  createAgent: CreateAgent;
  signal?: AbortSignal;
  log?: (message: string) => void;
  retryBaseMs?: number;
  retryMaxMs?: number;
  pollIntervalMs?: number;
}

const ACK_TEXT = '收到，处理中…';
const UNSUPPORTED_TEXT = '暂不支持该消息类型';
const DEFAULT_RETRY_BASE_MS = 1000;
const DEFAULT_RETRY_MAX_MS = 30_000;
const DEFAULT_POLL_INTERVAL_MS = 20;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    function onAbort() {
      if (timer !== undefined) clearTimeout(timer);
      resolve();
    }
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

interface MessageContext {
  baseUrl: string;
  botToken: string;
  stateDir: string;
  config: BotConfig;
  getAgent: (ownerUserId: string) => Promise<AgentHandle>;
  recordContextToken: (ownerUserId: string, contextToken: string, at: Date) => void;
  log: (message: string) => void;
}

interface QueuedInbound {
  message: InboundMessage;
  fingerprint: string;
  cursorCheckpoint?: string;
}

async function handleMessage(msg: InboundMessage, ctx: MessageContext): Promise<void> {
  if (msg.messageType !== MESSAGE_TYPE_USER) {
    ctx.log(`忽略非 Inbound 消息（type=${msg.messageType}）`);
    return;
  }
  if (!msg.contextToken) {
    ctx.log('忽略缺少 Context Token 的 Inbound');
    return;
  }
  if (!ctx.config.owner_user_id) {
    ctx.config.owner_user_id = msg.fromUserId;
    saveConfig(ctx.stateDir, ctx.config);
    ctx.log(`认领 Owner：${msg.fromUserId}`);
  } else if (msg.fromUserId !== ctx.config.owner_user_id) {
    ctx.log(`忽略非 Owner 的 Inbound：${msg.fromUserId}`);
    return;
  }
  const contextToken = msg.contextToken;
  const outbound = async (text: string) => {
    await sendMessage(ctx.baseUrl, ctx.botToken, { toUserId: msg.fromUserId, text, contextToken });
    ctx.log(`发出 Outbound：to=${msg.fromUserId}，长度=${text.length}`);
  };
  const textItem = msg.items.find((item) => item.type === ITEM_TYPE_TEXT && typeof item.text === 'string');
  ctx.log(`收到 Inbound：from=${msg.fromUserId}，类型=${textItem ? 'text' : 'other'}`);
  if (!textItem) {
    await outbound(UNSUPPORTED_TEXT);
    return;
  }

  let typingTicket: string | undefined;
  try {
    typingTicket = (
      await getConfig(ctx.baseUrl, ctx.botToken, { ilinkUserId: msg.fromUserId, contextToken })
    ).typingTicket;
  } catch (error) {
    ctx.log(`获取 typing ticket 失败：${errorMessage(error)}`);
  }
  const sendTypingStatus = async (status: typeof TYPING_STATUS_START | typeof TYPING_STATUS_STOP) => {
    if (!typingTicket) return;
    try {
      await sendTyping(ctx.baseUrl, ctx.botToken, {
        ilinkUserId: msg.fromUserId,
        typingTicket,
        status,
      });
    } catch (error) {
      ctx.log(`发送 typing 失败：${errorMessage(error)}`);
    }
  };
  await sendTypingStatus(TYPING_STATUS_START);
  try {
    await outbound(ACK_TEXT);
  } catch (error) {
    ctx.log(`发送 Ack 失败：${errorMessage(error)}`);
  }

  let reply: string | undefined;
  const typingTimer = setInterval(() => void sendTypingStatus(TYPING_STATUS_START), 5000);
  typingTimer.unref?.();
  try {
    const agent = await ctx.getAgent(msg.fromUserId);
    reply = await agent.prompt(textItem.text ?? '');
  } catch (error) {
    ctx.log(`Pi 处理失败：${errorMessage(error)}`);
    await outbound(`处理失败：${errorMessage(error)}`);
    return;
  } finally {
    clearInterval(typingTimer);
    await sendTypingStatus(TYPING_STATUS_STOP);
  }
  if (!reply?.trim()) {
    ctx.log('Pi 没有生成文本输出');
    await outbound('处理失败：没有生成文本回复');
    return;
  }
  for (const chunk of chunkText(reply)) {
    await outbound(chunk);
  }
}

export async function runDaemon(options: DaemonOptions): Promise<void> {
  const {
    baseUrl,
    botToken,
    stateDir,
    createAgent,
    signal,
    log = () => {},
    retryBaseMs = DEFAULT_RETRY_BASE_MS,
    retryMaxMs = DEFAULT_RETRY_MAX_MS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  } = options;
  acquireLock(stateDir);
  const agents = new Map<string, AgentHandle>();
  const stop = new AbortController();
  const onExternalAbort = () => stop.abort();
  if (signal?.aborted) stop.abort();
  else signal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const config = loadConfig(stateDir);
    const storedState = loadState(stateDir);
    let processedFingerprints = storedState.processed_fingerprints;
    let contextTokens = storedState.context_tokens;
    let safeCursor = storedState.cursor;
    let polledCursor = storedState.cursor;

    const persistState = () => {
      saveState(stateDir, {
        cursor: safeCursor,
        processed_fingerprints: processedFingerprints,
        ...(contextTokens ? { context_tokens: contextTokens } : {}),
      });
    };

    const recordContextToken = (ownerUserId: string, contextToken: string, at: Date) => {
      const updated = withContextToken(
        {
          cursor: safeCursor,
          processed_fingerprints: processedFingerprints,
          ...(contextTokens ? { context_tokens: contextTokens } : {}),
        },
        ownerUserId,
        contextToken,
        at,
      );
      contextTokens = updated.context_tokens;
      persistState();
    };

    const cwd = resolveCwd(config);
    const wechatSendTool = createWechatSendTool({ stateDir, log });
    const getAgent = async (ownerUserId: string): Promise<AgentHandle> => {
      const existing = agents.get(ownerUserId);
      if (existing) return existing;
      const created = await createAgent(cwd, ownerSessionDir(stateDir, ownerUserId), {
        customTools: [wechatSendTool],
      });
      agents.set(ownerUserId, created);
      return created;
    };
    const context: MessageContext = {
      baseUrl,
      botToken,
      stateDir,
      config,
      getAgent,
      recordContextToken,
      log,
    };

    const queue: QueuedInbound[] = [];
    let waiter: ((item: QueuedInbound | undefined) => void) | undefined;
    let busy = false;

    const wake = () => {
      if (!waiter) return;
      const resolve = waiter;
      waiter = undefined;
      resolve(queue.shift());
    };

    const enqueue = (item: QueuedInbound) => {
      queue.push(item);
      wake();
    };

    const nextItem = (): Promise<QueuedInbound | undefined> => {
      if (queue.length > 0) return Promise.resolve(queue.shift());
      if (stop.signal.aborted) return Promise.resolve(undefined);
      return new Promise((resolve) => {
        function resolveItem(item: QueuedInbound | undefined) {
          stop.signal.removeEventListener('abort', onAbort);
          resolve(item);
        }
        function onAbort() {
          if (waiter === resolveItem) waiter = undefined;
          resolve(undefined);
        }
        waiter = resolveItem;
        stop.signal.addEventListener('abort', onAbort, { once: true });
      });
    };

    const pollLoop = async () => {
      let retryAttempt = 0;
      while (!stop.signal.aborted) {
        let updates: UpdatesResult;
        try {
          updates = await getUpdates(baseUrl, botToken, polledCursor, stop.signal);
          retryAttempt = 0;
        } catch (error) {
          if (stop.signal.aborted) break;
          if (error instanceof IlinkApiError) {
            const message = `iLink 拒绝请求：${errorMessage(error)}；请重新运行 pnpm ilink:login 后重试`;
            log(message);
            throw new Error(message);
          }
          const delay = Math.min(retryMaxMs, retryBaseMs * 2 ** retryAttempt);
          retryAttempt = Math.min(retryAttempt + 1, 30);
          log(`接收消息失败：${errorMessage(error)}，${delay}ms 后重试`);
          await sleep(delay, stop.signal);
          continue;
        }
        if (stop.signal.aborted) break;

        const newCursor = updates.cursor;
        polledCursor = newCursor;
        if (updates.msgs.length > 0) {
          const lastIndex = updates.msgs.length - 1;
          const receivedAt = new Date();
          updates.msgs.forEach((message, index) => {
            if (message.messageType === MESSAGE_TYPE_USER && message.contextToken) {
              recordContextToken(message.fromUserId, message.contextToken, receivedAt);
            }
            enqueue({
              message,
              fingerprint: messageFingerprint(message),
              cursorCheckpoint: index === lastIndex ? newCursor : undefined,
            });
          });
        } else {
          if (!busy && queue.length === 0 && newCursor !== safeCursor) {
            safeCursor = newCursor;
            persistState();
          }
          await sleep(pollIntervalMs, stop.signal);
        }
      }
    };

    const workerLoop = async () => {
      while (!stop.signal.aborted) {
        const item = await nextItem();
        if (!item) {
          if (stop.signal.aborted) break;
          continue;
        }
        if (stop.signal.aborted) break;

        busy = true;
        let processed = false;
        try {
          if (processedFingerprints.includes(item.fingerprint)) {
            log(`忽略重复的 Inbound：${item.message.fromUserId}`);
          } else {
            await handleMessage(item.message, context);
          }
          processed = true;
        } catch (error) {
          log(`处理 Inbound 失败（未记为已处理，重启后会重试）：${errorMessage(error)}`);
        } finally {
          busy = false;
          if (processed) {
            processedFingerprints = rememberFingerprint(processedFingerprints, item.fingerprint);
            if (item.cursorCheckpoint !== undefined) safeCursor = item.cursorCheckpoint;
            if (queue.length === 0) safeCursor = polledCursor;
            persistState();
          }
        }
      }
    };

    let loopError: unknown;
    const poller = pollLoop().catch((error) => {
      loopError ??= error;
      stop.abort();
    });
    const worker = workerLoop().catch((error) => {
      loopError ??= error;
      stop.abort();
    });
    await Promise.all([poller, worker]);
    if (loopError !== undefined) throw loopError;
  } finally {
    signal?.removeEventListener('abort', onExternalAbort);
    try {
      for (const agent of agents.values()) {
        try {
          await agent.dispose();
        } catch (error) {
          log(`释放 Pi Session 失败：${errorMessage(error)}`);
        }
      }
    } finally {
      releaseLock(stateDir);
    }
  }
}
