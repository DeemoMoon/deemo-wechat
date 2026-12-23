import { fetchLoginQr, pollLoginStatus, type LoginStatus } from './client.ts';
import { saveCredentials, type BotCredentials } from '../state/token-store.ts';

export interface LoginOptions {
  baseUrl: string;
  stateDir: string;
  displayQr?: (content: string) => void;
  pollIntervalMs?: number;
  timeoutMs?: number;
  log?: (message: string) => void;
  signal?: AbortSignal;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('登录已取消'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('登录已取消'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function login(options: LoginOptions): Promise<BotCredentials> {
  const {
    baseUrl,
    stateDir,
    displayQr = () => {},
    pollIntervalMs = 1500,
    timeoutMs = 120_000,
    log = () => {},
    signal,
  } = options;

  if (signal?.aborted) throw new Error('登录已取消');
  const qr = await fetchLoginQr(baseUrl, signal);
  displayQr(qr.qrcodeImgContent);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error('登录已取消');
    let result: LoginStatus;
    try {
      result = await pollLoginStatus(baseUrl, qr.qrcode, signal);
    } catch (error) {
      if (signal?.aborted) throw new Error('登录已取消');
      throw error;
    }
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
    await sleep(pollIntervalMs, signal);
  }
  throw new Error('登录超时：二维码未被确认');
}
