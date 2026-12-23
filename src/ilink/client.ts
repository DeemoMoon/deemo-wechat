import { randomInt } from 'node:crypto';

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
  contextToken?: string;
  items: InboundItem[];
}

export interface UpdatesResult {
  msgs: InboundMessage[];
  cursor: string;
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

async function getJson<T>(url: string, label: string): Promise<T> {
  const res = await fetch(url, { headers: ilinkHeaders() });
  if (!res.ok) throw new Error(`${label}：HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function postJson<T>(url: string, botToken: string, payload: unknown, label: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: ilinkHeaders(botToken),
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) throw new Error(`${label}：HTTP ${res.status}`);
  return (await res.json()) as T;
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

function toInbound(raw: any): InboundMessage {
  const items: InboundItem[] = Array.isArray(raw?.item_list)
    ? raw.item_list.map((item: any) => ({
        type: Number(item?.type ?? 0),
        text: typeof item?.text_item?.text === 'string' ? item.text_item.text : undefined,
      }))
    : [];
  return {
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
): Promise<UpdatesResult> {
  const body = await postJson<{ msgs?: any[]; get_updates_buf?: string }>(
    `${normalizeBase(baseUrl)}/ilink/bot/getupdates`,
    botToken,
    { get_updates_buf: cursor, base_info: { channel_version: '1.0.2' } },
    '接收消息失败',
    signal,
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
        message_type: 2,
        message_state: 2,
        context_token: params.contextToken,
        item_list: [{ type: 1, text_item: { text: params.text } }],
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
