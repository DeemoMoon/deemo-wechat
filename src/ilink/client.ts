import { randomInt } from 'node:crypto';

export interface LoginQr {
  qrcode: string;
  qrcodeImgContent: string;
}

export interface LoginStatus {
  status: string;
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

export async function fetchLoginQr(baseUrl: string): Promise<LoginQr> {
  const res = await fetch(`${baseUrl}/ilink/bot/get_bot_qrcode?bot_type=3`, { headers: ilinkHeaders() });
  if (!res.ok) throw new Error(`获取登录二维码失败：HTTP ${res.status}`);
  const body = (await res.json()) as { qrcode?: string; qrcode_img_content?: string };
  if (!body.qrcode) throw new Error('获取登录二维码失败：响应缺少 qrcode');
  return { qrcode: body.qrcode, qrcodeImgContent: body.qrcode_img_content ?? body.qrcode };
}

export async function pollLoginStatus(baseUrl: string, qrcode: string): Promise<LoginStatus> {
  const res = await fetch(`${baseUrl}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`, {
    headers: ilinkHeaders(),
  });
  if (!res.ok) throw new Error(`轮询扫码状态失败：HTTP ${res.status}`);
  const body = (await res.json()) as {
    status?: string;
    bot_token?: string;
    baseurl?: string;
  };
  return { status: body.status ?? 'waiting', botToken: body.bot_token, baseUrl: body.baseurl };
}
