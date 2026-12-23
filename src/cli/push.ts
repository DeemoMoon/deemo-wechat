import http from 'node:http';
import { join } from 'node:path';
import { pushText, PushError } from '../bridge/push.ts';
import { createFileLogger, defaultLogFile } from '../log.ts';
import { defaultStateDir } from '../state/token-store.ts';

interface SocketResponse {
  status: number;
  body: string;
}

function sendViaSocket(socketPath: string, text: string, timeoutMs = 20_000): Promise<SocketResponse> {
  const payload = JSON.stringify({ text });
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath,
        path: '/send',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(payload);
  });
}

function parseError(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    return typeof parsed.error === 'string' ? parsed.error : undefined;
  } catch {
    return undefined;
  }
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  let direct = false;
  const parts: string[] = [];
  for (const arg of rawArgs) {
    if (arg === '--direct') direct = true;
    else parts.push(arg);
  }
  const text = parts.join(' ');
  if (!text) {
    console.error('用法：pnpm wechat:push "文本"  （--direct 跳过本地通道接口，直接发送）');
    process.exitCode = 1;
    return;
  }

  const stateDir = defaultStateDir();
  if (!direct) {
    try {
      const response = await sendViaSocket(join(stateDir, 'control.sock'), text);
      if (response.status >= 200 && response.status < 300) {
        const parsed = JSON.parse(response.body) as { chunks?: number };
        console.log(`已通过微信通道发送（${parsed.chunks ?? 1} 段）`);
        return;
      }
      if (response.status === 400 || response.status === 409) {
        console.error(parseError(response.body) ?? `发送失败（HTTP ${response.status}）`);
        process.exitCode = 1;
        return;
      }
      console.error(`本地通道接口返回 HTTP ${response.status}，回退到直接发送`);
    } catch (error) {
      if (error instanceof Error && error.message !== 'timeout') {
        console.error(`本地通道接口不可用（${error.message}），回退到直接发送`);
      } else {
        console.error('本地通道接口超时，回退到直接发送');
      }
    }
  }

  const fileLog = createFileLogger(defaultLogFile());
  const log = (message: string) => {
    console.error(message);
    fileLog(message);
  };
  try {
    const result = await pushText({ stateDir, text, log });
    const success = `Push 发送成功：${result.ownerUserId}（${result.chunks} 段）`;
    console.log(success);
    fileLog(success);
  } catch (error) {
    log(error instanceof Error ? error.message : String(error));
    process.exitCode = error instanceof PushError ? 1 : 1;
  } finally {
    await fileLog.flush().catch(() => {});
  }
}

await main();
