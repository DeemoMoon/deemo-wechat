import { homedir } from 'node:os';
import { getUpdates, sendMessage, sendTyping, type InboundMessage } from '../ilink/client.ts';
import { loadConfig, saveConfig, type BotConfig } from '../state/config-store.ts';
import { acquireLock, releaseLock } from '../state/lock.ts';

export interface AgentHandle {
  prompt(text: string): Promise<string | undefined>;
  dispose(): void | Promise<void>;
}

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
  log: (message: string) => void;
}

async function handleMessage(msg: InboundMessage, ctx: MessageContext): Promise<void> {
  if (msg.messageType !== 1) {
    ctx.log(`忽略非用户消息（type=${msg.messageType}）`);
    return;
  }
  if (!ctx.config.ownerUserId) {
    ctx.config.ownerUserId = msg.fromUserId;
    saveConfig(ctx.stateDir, ctx.config);
    ctx.log(`认领 Owner：${msg.fromUserId}`);
  } else if (msg.fromUserId !== ctx.config.ownerUserId) {
    ctx.log(`忽略非 Owner 消息：${msg.fromUserId}`);
    return;
  }
  if (!msg.contextToken) {
    ctx.log('忽略缺少 context_token 的消息');
    return;
  }
  const contextToken = msg.contextToken;
  const textItem = msg.items.find((item) => item.type === 1 && typeof item.text === 'string');
  if (!textItem) {
    await sendMessage(ctx.baseUrl, ctx.botToken, {
      toUserId: msg.fromUserId,
      text: UNSUPPORTED_TEXT,
      contextToken,
    });
    return;
  }

  try {
    await sendTyping(ctx.baseUrl, ctx.botToken, { toUserId: msg.fromUserId, contextToken });
  } catch (error) {
    ctx.log(`发送 typing 失败：${errorMessage(error)}`);
  }
  await sendMessage(ctx.baseUrl, ctx.botToken, { toUserId: msg.fromUserId, text: ACK_TEXT, contextToken });

  let reply: string | undefined;
  try {
    reply = (await ctx.agent.prompt(textItem.text ?? ''))?.trim();
  } catch (error) {
    await sendMessage(ctx.baseUrl, ctx.botToken, {
      toUserId: msg.fromUserId,
      text: `处理失败：${errorMessage(error)}`,
      contextToken,
    });
    return;
  }
  if (!reply) {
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
    const context: MessageContext = { baseUrl, botToken, stateDir, config, agent, log };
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
          log(`处理消息失败：${errorMessage(error)}`);
        }
      }
      if (updates.msgs.length === 0) await sleep(20, signal);
    }
  } finally {
    await agent?.dispose();
    releaseLock(stateDir);
  }
}
