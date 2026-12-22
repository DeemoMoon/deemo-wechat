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
