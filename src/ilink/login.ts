import { fetchLoginQr, pollLoginStatus } from './client.ts';
import { saveCredentials, type BotCredentials } from '../state/token-store.ts';

export interface LoginOptions {
  baseUrl: string;
  stateDir: string;
  displayQr?: (content: string) => void;
  pollIntervalMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

const sleepDefault = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function login(options: LoginOptions): Promise<BotCredentials> {
  const {
    baseUrl,
    stateDir,
    displayQr = () => {},
    pollIntervalMs = 1500,
    timeoutMs = 120_000,
    sleep = sleepDefault,
    log = () => {},
  } = options;

  const qr = await fetchLoginQr(baseUrl);
  displayQr(qr.qrcodeImgContent);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await pollLoginStatus(baseUrl, qr.qrcode);
    if (result.status === 'confirmed') {
      if (!result.botToken) throw new Error('登录失败：扫码已确认但未返回 bot_token');
      const creds: BotCredentials = {
        botToken: result.botToken,
        baseUrl: result.baseUrl ?? baseUrl,
        savedAt: new Date().toISOString(),
      };
      saveCredentials(stateDir, creds);
      return creds;
    }
    if (result.status === 'expired') {
      throw new Error('登录二维码已过期，请重新运行登录');
    }
    log(`等待扫码：${result.status}`);
    await sleep(pollIntervalMs);
  }
  throw new Error('登录超时：二维码未被确认');
}
