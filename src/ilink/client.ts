import { randomInt, randomUUID } from 'node:crypto';

export const MESSAGE_TYPE_USER = 1;
export const MESSAGE_TYPE_BOT = 2;
export const MESSAGE_STATE_FINISH = 2;
export const ITEM_TYPE_TEXT = 1;
export const TYPING_STATUS_START = 1;
export const TYPING_STATUS_STOP = 2;

const CHANNEL_VERSION = '2.4.8';
const BOT_AGENT = 'wechat-ilink-bot/0.1.0';
const DEFAULT_TIMEOUT_MS = 15_000;
const LONG_POLL_TIMEOUT_MS = 60_000;

function baseInfo() {
  return { channel_version: CHANNEL_VERSION, bot_agent: BOT_AGENT };
}

export interface LoginQr {
  qrcode: string;
  qrcodeImgContent: string;
}

export type LoginState = 'waiting' | 'confirmed' | 'expired' | 'unknown';

export interface LoginStatus {
  status: LoginState;
  botToken?: string;
  baseUrl?: string;
}

export interface InboundItem {
  type: number;
  text?: string;
}

export interface InboundMessage {
  fromUserId: string;
  toUserId: string;
  messageType: number;
  messageId?: string;
  timestamp?: string;
  contextToken?: string;
  items: InboundItem[];
}

export interface UpdatesResult {
  msgs: InboundMessage[];
  cursor: string;
}

export class IlinkApiError extends Error {
  readonly ret?: number;
  readonly errcode?: number;
  readonly status?: number;

  constructor(message: string, options: { ret?: number; errcode?: number; status?: number } = {}) {
    super(message);
    this.name = 'IlinkApiError';
    this.ret = options.ret;
    this.errcode = options.errcode;
    this.status = options.status;
  }
}

export function ilinkHeaders(botToken?: string): Record<string, string> {
  const uin = Buffer.from(String(randomInt(0, 0xffffffff)), 'utf8').toString('base64');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    AuthorizationType: 'ilink_bot_token',
    'X-WECHAT-UIN': uin,
  };
  if (botToken) headers.Authorization = `Bearer ${botToken}`;
  return headers;
}

function normalizeBase(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '');
}

function checkBusinessError(body: any, label: string): void {
  if (typeof body?.ret === 'number' && body.ret !== 0) {
    throw new IlinkApiError(`${label}: ret ${body.ret}`, { ret: body.ret });
  }
  if (typeof body?.errcode === 'number' && body.errcode !== 0) {
    throw new IlinkApiError(`${label}: errcode ${body.errcode}`, { errcode: body.errcode });
  }
}

interface RequestOptions {
  method: 'GET' | 'POST';
  botToken?: string;
  body?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
}

async function requestJson<T>(url: string, options: RequestOptions, label: string): Promise<T> {
  const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
  const res = await fetch(url, {
    method: options.method,
    headers: ilinkHeaders(options.botToken),
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    signal,
  });
  if (!res.ok) {
    await res.arrayBuffer().catch(() => {});
    if (res.status === 401 || res.status === 403) {
      throw new IlinkApiError(`${label}: HTTP ${res.status}`, { status: res.status });
    }
    throw new Error(`${label}: HTTP ${res.status}`);
  }
  const body = (await res.json()) as T;
  checkBusinessError(body, label);
  return body;
}

export async function fetchLoginQr(baseUrl: string, signal?: AbortSignal): Promise<LoginQr> {
  const body = await requestJson<{ qrcode?: string; qrcode_img_content?: string }>(
    `${normalizeBase(baseUrl)}/ilink/bot/get_bot_qrcode?bot_type=3`,
    { method: 'POST', body: { local_token_list: [] }, signal },
    'Failed to get login QR code',
  );
  if (!body.qrcode) throw new Error('Failed to get login QR code: missing qrcode');
  return { qrcode: body.qrcode, qrcodeImgContent: body.qrcode_img_content ?? body.qrcode };
}

export async function pollLoginStatus(baseUrl: string, qrcode: string, signal?: AbortSignal): Promise<LoginStatus> {
  const body = await requestJson<{ status?: string; bot_token?: string; baseurl?: string }>(
    `${normalizeBase(baseUrl)}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`,
    { method: 'GET', signal, timeoutMs: 20_000 },
    'Failed to poll login status',
  );
  const raw = body.status ?? 'waiting';
  const status: LoginState = raw === 'waiting' || raw === 'confirmed' || raw === 'expired' ? raw : 'unknown';
  return { status, botToken: body.bot_token, baseUrl: body.baseurl };
}

function toInbound(raw: any): InboundMessage {
  const items: InboundItem[] = Array.isArray(raw?.item_list)
    ? raw.item_list.map((item: any) => ({
        type: Number(item?.type ?? 0),
        text: typeof item?.text_item?.text === 'string' ? item.text_item.text : undefined,
      }))
    : [];
  const messageId =
    typeof raw?.message_id === 'string' || typeof raw?.message_id === 'number'
      ? String(raw.message_id)
      : typeof raw?.id === 'string' || typeof raw?.id === 'number'
        ? String(raw.id)
        : undefined;
  const timestamp =
    typeof raw?.timestamp === 'string' || typeof raw?.timestamp === 'number'
      ? String(raw.timestamp)
      : typeof raw?.create_time_ms === 'string' || typeof raw?.create_time_ms === 'number'
        ? String(raw.create_time_ms)
        : undefined;
  return {
    fromUserId: String(raw?.from_user_id ?? ''),
    toUserId: String(raw?.to_user_id ?? ''),
    messageType: Number(raw?.message_type ?? 0),
    ...(messageId ? { messageId } : {}),
    ...(timestamp ? { timestamp } : {}),
    contextToken: typeof raw?.context_token === 'string' ? raw.context_token : undefined,
    items,
  };
}

export async function getUpdates(
  baseUrl: string,
  botToken: string,
  cursor: string,
  signal?: AbortSignal,
): Promise<UpdatesResult> {
  const body = await requestJson<{ msgs?: any[]; get_updates_buf?: string }>(
    `${normalizeBase(baseUrl)}/ilink/bot/getupdates`,
    {
      method: 'POST',
      botToken,
      body: { get_updates_buf: cursor, base_info: baseInfo() },
      signal,
      timeoutMs: LONG_POLL_TIMEOUT_MS,
    },
    'Failed to receive messages',
  );
  return {
    msgs: (body.msgs ?? []).map(toInbound),
    cursor: body.get_updates_buf ?? cursor,
  };
}

export async function sendMessage(
  baseUrl: string,
  botToken: string,
  params: { toUserId: string; text: string; contextToken: string },
  options: { signal?: AbortSignal } = {},
): Promise<void> {
  await requestJson(
    `${normalizeBase(baseUrl)}/ilink/bot/sendmessage`,
    {
      method: 'POST',
      botToken,
      signal: options.signal,
      body: {
        msg: {
          from_user_id: '',
          to_user_id: params.toUserId,
          client_id: `bot-${randomUUID()}`,
          message_type: MESSAGE_TYPE_BOT,
          message_state: MESSAGE_STATE_FINISH,
          context_token: params.contextToken,
          item_list: [{ type: ITEM_TYPE_TEXT, text_item: { text: params.text } }],
        },
        base_info: baseInfo(),
      },
    },
    'Failed to send message',
  );
}

export async function sendTyping(
  baseUrl: string,
  botToken: string,
  params: { ilinkUserId: string; typingTicket: string; status: typeof TYPING_STATUS_START | typeof TYPING_STATUS_STOP },
  options: { signal?: AbortSignal } = {},
): Promise<void> {
  await requestJson(
    `${normalizeBase(baseUrl)}/ilink/bot/sendtyping`,
    {
      method: 'POST',
      botToken,
      signal: options.signal,
      body: {
        ilink_user_id: params.ilinkUserId,
        typing_ticket: params.typingTicket,
        status: params.status,
        base_info: baseInfo(),
      },
    },
    'Failed to send typing status',
  );
}

export async function getConfig(
  baseUrl: string,
  botToken: string,
  params: { ilinkUserId: string; contextToken?: string },
  options: { signal?: AbortSignal } = {},
): Promise<{ typingTicket?: string }> {
  const body = await requestJson<{ ret?: number; typing_ticket?: string }>(
    `${normalizeBase(baseUrl)}/ilink/bot/getconfig`,
    {
      method: 'POST',
      botToken,
      signal: options.signal,
      body: {
        ilink_user_id: params.ilinkUserId,
        ...(params.contextToken ? { context_token: params.contextToken } : {}),
        base_info: baseInfo(),
      },
    },
    'Failed to get config',
  );
  return { typingTicket: body.typing_ticket };
}
