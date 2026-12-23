import { sendMessage } from '../ilink/client.ts';
import { loadConfig, type BotConfig } from '../state/config-store.ts';
import { loadState, type BotState, type ContextTokenRecord } from '../state/state-store.ts';
import { loadCredentials, type BotCredentials } from '../state/token-store.ts';
import { chunkText } from './chunk.ts';

export const CONTEXT_TOKEN_WINDOW_MS = 24 * 60 * 60 * 1000;

export class PushError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PushError';
  }
}

export function pushErrorCode(error: unknown): string {
  if (error instanceof PushError) {
    if (error.message.includes('过期')) return 'TOKEN_EXPIRED';
    if (error.message.includes('尚未登录')) return 'NO_CREDENTIALS';
    if (error.message.includes('未连接')) return 'NOT_CONNECTED';
    if (error.message.includes('Context Token') || error.message.includes('Owner')) return 'NO_OWNER';
  }
  return 'SEND_FAILED';
}

export function isContextTokenExpired(
  updatedAt: string,
  nowMs: number = Date.now(),
  windowMs: number = CONTEXT_TOKEN_WINDOW_MS,
): boolean {
  const timestamp = Date.parse(updatedAt);
  if (!Number.isFinite(timestamp)) return true;
  return nowMs - timestamp > windowMs;
}

function latestContextTokenOwner(tokens: Record<string, ContextTokenRecord>): string | undefined {
  let owner: string | undefined;
  let latest = Number.NEGATIVE_INFINITY;
  for (const [ownerUserId, record] of Object.entries(tokens)) {
    const timestamp = Date.parse(record.updated_at);
    const comparable = Number.isFinite(timestamp) ? timestamp : Number.NEGATIVE_INFINITY;
    if (owner === undefined || comparable > latest) {
      owner = ownerUserId;
      latest = comparable;
    }
  }
  return owner;
}

export interface ResolvedPushTarget {
  ownerUserId: string;
  contextToken: string;
  updatedAt: string;
}

export function resolveOwnerContextToken(
  state: BotState,
  configuredOwnerUserId?: string,
  nowMs: number = Date.now(),
): ResolvedPushTarget {
  const tokens = state.context_tokens ?? {};
  const ownerUserId = configuredOwnerUserId?.trim() || latestContextTokenOwner(tokens);
  if (!ownerUserId) {
    throw new PushError('没有可用的 Context Token：请先通过微信给 Bot 发送一条消息');
  }
  const record = tokens[ownerUserId];
  if (!record?.context_token) {
    throw new PushError(`Owner ${ownerUserId} 没有可用的 Context Token：请先通过微信给 Bot 发送一条消息`);
  }
  if (isContextTokenExpired(record.updated_at, nowMs)) {
    throw new PushError('Context Token 已过期（超过 24 小时窗口）：请先通过微信给 Bot 发送一条消息');
  }
  return {
    ownerUserId,
    contextToken: record.context_token,
    updatedAt: record.updated_at,
  };
}

export interface PushOptions {
  stateDir: string;
  text: string;
  credentials?: BotCredentials;
  config?: BotConfig;
  state?: BotState;
  now?: () => number;
  log?: (message: string) => void;
  signal?: AbortSignal;
}

export interface PushResult {
  ownerUserId: string;
  chunks: number;
  contextTokenUpdatedAt: string;
}

export async function pushText(options: PushOptions): Promise<PushResult> {
  const credentials = options.credentials ?? loadCredentials(options.stateDir);
  if (!credentials) {
    throw new PushError('尚未登录：请打开 /wechat 面板按 L 扫码登录');
  }
  if (options.text.length === 0) {
    throw new PushError('Push 文本不能为空');
  }
  const config = options.config ?? loadConfig(options.stateDir);
  const state = options.state ?? loadState(options.stateDir);
  const target = resolveOwnerContextToken(state, config.owner_user_id, options.now?.() ?? Date.now());
  const chunks = chunkText(options.text);
  for (const chunk of chunks) {
    await sendMessage(credentials.baseUrl, credentials.botToken, {
      toUserId: target.ownerUserId,
      text: chunk,
      contextToken: target.contextToken,
    }, { signal: options.signal });
    options.log?.(`发出 Push：to=${target.ownerUserId}，长度=${chunk.length}`);
  }
  return {
    ownerUserId: target.ownerUserId,
    chunks: chunks.length,
    contextTokenUpdatedAt: target.updatedAt,
  };
}
