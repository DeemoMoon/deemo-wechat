import { randomInt, randomUUID } from 'node:crypto';

export const MESSAGE_TYPE_USER = 1;
export const MESSAGE_TYPE_BOT = 2;
export const MESSAGE_STATE_FINISH = 2;
export const ITEM_TYPE_TEXT = 1;
export const TYPING_STATUS_START = 1;
export const TYPING_STATUS_STOP = 2;

const CHANNEL_VERSION = '2.4.8';
const BOT_AGENT = 'wechat-ilink-bot/0.1.0';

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
  messageId?: string;
  timestamp?: string;
  fromUserId: string;
  toUserId: string;
  messageType: number;
  contextToken?: string;
  items: InboundItem[];
}

export interface UpdatesResult {
  msgs: InboundMessage[];
  cursor: string;
}

export class IlinkApiError extends Error {
  readonly ret?: number;
  readonly status?: number;

  constructor(message: string, ret?: number, status?: number) {
    super(message);
    this.name = 'IlinkApiError';
    this.ret = ret;
    this.status = status;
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
    throw new IlinkApiError(`${label}：ret ${body.ret}`, body.ret);
  }
  if (typeof body?.errcode === 'number' && body.errcode !== 0) {
    throw new IlinkApiError(`${label}：errcode ${body.errcode}`, body.errcode);
  }
}

function checkHttpStatus(res: Response, label: string): void {
  if (res.ok) return;
  if (res.status === 401 || res.status === 403) {
    throw new IlinkApiError(`${label}：HTTP ${res.status}`, undefined, res.status);
  }
  throw new Error(`${label}：HTTP ${res.status}`);
}

interface RequestOptions {
  method: 'GET' | 'POST';
  botToken?: string;
  body?: unknown;
  signal?: AbortSignal;
}

async function requestJson<T>(url: string, options: RequestOptions, label: string): Promise<T> {
  const res = await fetch(url, {
    method: options.method,
    headers: ilinkHeaders(options.botToken),
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  checkHttpStatus(res, label);
  const body = (await res.json()) as T;
  checkBusinessError(body, label);
  return body;
}

export async function fetchLoginQr(baseUrl: string): Promise<LoginQr> {
  const body = await requestJson<{ qrcode?: string; qrcode_img_content?: string }>(
    `${normalizeBase(baseUrl)}/ilink/bot/get_bot_qrcode?bot_type=3`,
    { method: 'POST', body: { local_token_list: [] } },
    '获取登录二维码失败',
  );
  if (!body.qrcode) throw new Error('获取登录二维码失败：响应缺少 qrcode');
  return { qrcode: body.qrcode, qrcodeImgContent: body.qrcode_img_content ?? body.qrcode };
}

export async function pollLoginStatus(baseUrl: string, qrcode: string): Promise<LoginStatus> {
  const body = await requestJson<{ status?: string; bot_token?: string; baseurl?: string }>(
    `${normalizeBase(baseUrl)}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`,
    { method: 'GET' },
    '轮询扫码状态失败',
  );
  const raw = body.status ?? 'waiting';
  const status: LoginState = raw === 'waiting' || raw === 'confirmed' || raw === 'expired' ? raw : 'unknown';
  return { status, botToken: body.bot_token, baseUrl: body.baseurl };
}

function scalarString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function toInbound(raw: any): InboundMessage {
  const items: InboundItem[] = Array.isArray(raw?.item_list)
    ? raw.item_list.map((item: any) => ({
        type: Number(item?.type ?? 0),
        text: typeof item?.text_item?.text === 'string' ? item.text_item.text : undefined,
      }))
    : [];
  return {
    messageId:
      scalarString(raw?.message_id) ??
      scalarString(raw?.msg_id) ??
      scalarString(raw?.messageId) ??
      scalarString(raw?.msgId) ??
      scalarString(raw?.id),
    timestamp:
      scalarString(raw?.timestamp) ??
      scalarString(raw?.create_time_ms) ??
      scalarString(raw?.create_time) ??
      scalarString(raw?.createTime) ??
      scalarString(raw?.msg_time),
    fromUserId: String(raw?.from_user_id ?? ''),
    toUserId: String(raw?.to_user_id ?? ''),
    messageType: Number(raw?.message_type ?? 0),
    contextToken: typeof raw?.context_token === 'string' ? raw.context_token : undefined,
    items,
  };
}

export async function getUpdates(
  baseUrl: string,
  botToken: string,
  cursor: string,
  signal?: AbortSignal,
  timeoutMs = 60_000,
): Promise<UpdatesResult> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const body = await requestJson<{ msgs?: any[]; get_updates_buf?: string }>(
    `${normalizeBase(baseUrl)}/ilink/bot/getupdates`,
    {
      method: 'POST',
      botToken,
      body: { get_updates_buf: cursor, base_info: baseInfo() },
      signal: requestSignal,
    },
    '接收消息失败',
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
): Promise<void> {
  await requestJson(
    `${normalizeBase(baseUrl)}/ilink/bot/sendmessage`,
    {
      method: 'POST',
      botToken,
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
    '发送消息失败',
  );
}

export async function sendTyping(
  baseUrl: string,
  botToken: string,
  params: { ilinkUserId: string; typingTicket: string; status: typeof TYPING_STATUS_START | typeof TYPING_STATUS_STOP },
): Promise<void> {
  await requestJson(
    `${normalizeBase(baseUrl)}/ilink/bot/sendtyping`,
    {
      method: 'POST',
      botToken,
      body: {
        ilink_user_id: params.ilinkUserId,
        typing_ticket: params.typingTicket,
        status: params.status,
        base_info: baseInfo(),
      },
    },
    '发送输入状态失败',
  );
}

export async function getConfig(
  baseUrl: string,
  botToken: string,
  params: { ilinkUserId: string; contextToken?: string },
): Promise<{ typingTicket?: string }> {
  const body = await requestJson<{ ret?: number; typing_ticket?: string }>(
    `${normalizeBase(baseUrl)}/ilink/bot/getconfig`,
    {
      method: 'POST',
      botToken,
      body: {
        ilink_user_id: params.ilinkUserId,
        ...(params.contextToken ? { context_token: params.contextToken } : {}),
        base_info: baseInfo(),
      },
    },
    '获取配置失败',
  );
  return { typingTicket: body.typing_ticket };
}
