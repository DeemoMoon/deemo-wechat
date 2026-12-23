import { homedir } from 'node:os';
import {
  ITEM_TYPE_TEXT,
  MESSAGE_TYPE_USER,
  getConfig,
  getUpdates,
  sendMessage,
  sendTyping,
  type InboundMessage,
} from '../ilink/client.ts';
import type { AgentHandle } from './agent.ts';
import { loadConfig, saveConfig, type BotConfig } from '../state/config-store.ts';
import { acquireLock, releaseLock } from '../state/lock.ts';

export interface DaemonOptions {
  baseUrl: string;
  botToken: string;
  stateDir: string;
  createAgent: (cwd: string) => Promise<AgentHandle>;
  signal?: AbortSignal;
  log?: (message: string) => void;
}

const ACK_TEXT = '收到，处理中…';
const UNSUPPORTED_TEXT = '暂不支持该消息类型';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || /aborted/i.test(error.message));
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

interface MessageContext {
  baseUrl: string;
  botToken: string;
  stateDir: string;
  config: BotConfig;
  agent: AgentHandle;
  typingTicket?: string;
  log: (message: string) => void;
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
  const textItem = msg.items.find((item) => item.type === ITEM_TYPE_TEXT && typeof item.text === 'string');
  if (!textItem) {
    await sendMessage(ctx.baseUrl, ctx.botToken, {
      toUserId: msg.fromUserId,
      text: UNSUPPORTED_TEXT,
      contextToken,
    });
    return;
  }

  try {
    await sendTyping(ctx.baseUrl, ctx.botToken, {
      toUserId: msg.fromUserId,
      contextToken,
      typingTicket: ctx.typingTicket,
    });
  } catch (error) {
    ctx.log(`发送 typing 失败：${errorMessage(error)}`);
  }
  try {
    await sendMessage(ctx.baseUrl, ctx.botToken, { toUserId: msg.fromUserId, text: ACK_TEXT, contextToken });
  } catch (error) {
    ctx.log(`发送 Ack 失败：${errorMessage(error)}`);
  }

  let reply: string | undefined;
  try {
    reply = await ctx.agent.prompt(textItem.text ?? '');
  } catch (error) {
    await sendMessage(ctx.baseUrl, ctx.botToken, {
      toUserId: msg.fromUserId,
      text: `处理失败：${errorMessage(error)}`,
      contextToken,
    });
    return;
  }
  if (!reply?.trim()) {
    await sendMessage(ctx.baseUrl, ctx.botToken, {
      toUserId: msg.fromUserId,
      text: '处理失败：没有生成文本回复',
      contextToken,
    });
    return;
  }
  await sendMessage(ctx.baseUrl, ctx.botToken, { toUserId: msg.fromUserId, text: reply, contextToken });
}

export async function runDaemon(options: DaemonOptions): Promise<void> {
  const { baseUrl, botToken, stateDir, createAgent, signal, log = () => {} } = options;
  acquireLock(stateDir);
  let agent: AgentHandle | undefined;
  try {
    const config = loadConfig(stateDir);
    const cwd = config.cwd ?? homedir();
    agent = await createAgent(cwd);
    let typingTicket: string | undefined;
    try {
      typingTicket = (await getConfig(baseUrl, botToken)).typingTicket;
    } catch (error) {
      log(`获取 typing ticket 失败：${errorMessage(error)}`);
    }
    const context: MessageContext = { baseUrl, botToken, stateDir, config, agent, typingTicket, log };
    let cursor = '';

    while (!signal?.aborted) {
      let updates;
      try {
        updates = await getUpdates(baseUrl, botToken, cursor, signal);
      } catch (error) {
        if (signal?.aborted || isAbort(error)) break;
        log(`接收消息失败：${errorMessage(error)}`);
        await sleep(1000, signal);
        continue;
      }
      cursor = updates.cursor;
      for (const msg of updates.msgs) {
        if (signal?.aborted) break;
        try {
          await handleMessage(msg, context);
        } catch (error) {
          log(`处理 Inbound 失败：${errorMessage(error)}`);
        }
      }
      if (updates.msgs.length === 0) await sleep(20, signal);
    }
  } finally {
    await agent?.dispose();
    releaseLock(stateDir);
  }
}
