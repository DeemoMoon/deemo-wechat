import { createRequire } from 'node:module';
import { login } from '../ilink/login.ts';
import { defaultStateDir } from '../state/token-store.ts';

const require = createRequire(import.meta.url);
const qrcodeTerminal = require('qrcode-terminal') as { generate(input: string, opts?: { small?: boolean }): void };

const baseUrl = process.env.WECHAT_ILINK_BASE_URL ?? 'https://ilinkai.weixin.qq.com';
const stateDir = defaultStateDir();

try {
  await login({
    baseUrl,
    stateDir,
    displayQr: (content) => {
      console.log('请用微信扫描二维码登录：');
      qrcodeTerminal.generate(content, { small: true });
      console.log(content);
    },
    log: (message) => console.error(message),
  });
  console.log('登录成功，凭证已保存');
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
