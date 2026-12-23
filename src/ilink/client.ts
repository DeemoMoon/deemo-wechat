import { randomInt } from 'node:crypto';

export const MESSAGE_TYPE_USER = 1;
export const MESSAGE_TYPE_BOT = 2;
export const MESSAGE_STATE_FINISH = 2;
export const ITEM_TYPE_TEXT = 1;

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
}

function checkHttpStatus(res: Response, label: string): void {
  if (res.ok) return;
  if (res.status === 401 || res.status === 403) {
    throw new IlinkApiError(`${label}：HTTP ${res.status}`, undefined, res.status);
  }
  throw new Error(`${label}：HTTP ${res.status}`);
}

async function getJson<T>(url: string, label: string): Promise<T> {
  const res = await fetch(url, { headers: ilinkHeaders() });
  checkHttpStatus(res, label);
  const body = (await res.json()) as T;
  checkBusinessError(body, label);
  return body;
}

async function postJson<T>(url: string, botToken: string, payload: unknown, label: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: ilinkHeaders(botToken),
    body: JSON.stringify(payload),
    signal,
  });
  checkHttpStatus(res, label);
  const body = (await res.json()) as T;
  checkBusinessError(body, label);
  return body;
}

export async function fetchLoginQr(baseUrl: string): Promise<LoginQr> {
  const body = await getJson<{ qrcode?: string; qrcode_img_content?: string }>(
    `${normalizeBase(baseUrl)}/ilink/bot/get_bot_qrcode?bot_type=3`,
    '获取登录二维码失败',
  );
  if (!body.qrcode) throw new Error('获取登录二维码失败：响应缺少 qrcode');
  return { qrcode: body.qrcode, qrcodeImgContent: body.qrcode_img_content ?? body.qrcode };
}

export async function pollLoginStatus(baseUrl: string, qrcode: string): Promise<LoginStatus> {
  const body = await getJson<{ status?: string; bot_token?: string; baseurl?: string }>(
    `${normalizeBase(baseUrl)}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`,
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
  const body = await postJson<{ msgs?: any[]; get_updates_buf?: string }>(
    `${normalizeBase(baseUrl)}/ilink/bot/getupdates`,
    botToken,
    { get_updates_buf: cursor, base_info: { channel_version: '1.0.2' } },
    '接收消息失败',
    requestSignal,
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
  await postJson(
    `${normalizeBase(baseUrl)}/ilink/bot/sendmessage`,
    botToken,
    {
      msg: {
        to_user_id: params.toUserId,
        message_type: MESSAGE_TYPE_BOT,
        message_state: MESSAGE_STATE_FINISH,
        context_token: params.contextToken,
        item_list: [{ type: ITEM_TYPE_TEXT, text_item: { text: params.text } }],
      },
    },
    '发送消息失败',
  );
}

export async function sendTyping(
  baseUrl: string,
  botToken: string,
  params: { toUserId: string; contextToken: string; typingTicket?: string },
): Promise<void> {
  await postJson(
    `${normalizeBase(baseUrl)}/ilink/bot/sendtyping`,
    botToken,
    {
      to_user_id: params.toUserId,
      context_token: params.contextToken,
      ...(params.typingTicket ? { typing_ticket: params.typingTicket } : {}),
    },
    '发送输入状态失败',
  );
}

export async function getConfig(baseUrl: string, botToken: string): Promise<{ typingTicket?: string }> {
  const body = await postJson<{ typing_ticket?: string }>(
    `${normalizeBase(baseUrl)}/ilink/bot/getconfig`,
    botToken,
    { base_info: { channel_version: '1.0.2' } },
    '获取配置失败',
  );
  return { typingTicket: body.typing_ticket };
}
