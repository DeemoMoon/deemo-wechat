import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { chmod, mkdir, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { PushError, pushErrorCode } from '../bridge/push.ts';

export interface ControlServerOptions {
  socketPath: string;
  send(text: string): Promise<{ ownerUserId: string; chunks: number }>;
  log?: (message: string) => void;
  maxBodyBytes?: number;
  maxTextLength?: number;
}

export interface ControlServer {
  path: string;
  close(): Promise<void>;
}

const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_MAX_TEXT_LENGTH = 20_000;

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const fail = (error: Error) => {
      if (done) return;
      done = true;
      reject(error);
    };
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        fail(new Error('请求体过大'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (error) => fail(error));
  });
}

function respond(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
}

export async function startControlServer(options: ControlServerOptions): Promise<ControlServer> {
  const { socketPath, send, log = () => {} } = options;
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const maxTextLength = options.maxTextLength ?? DEFAULT_MAX_TEXT_LENGTH;
  const dir = dirname(socketPath);

  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => {});
  if (existsSync(socketPath)) await unlink(socketPath).catch(() => {});

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (req.method !== 'POST' || url.pathname !== '/send') {
        respond(res, 404, { ok: false, apiVersion: '1', code: 'USAGE', error: '只支持 POST /send' });
        return;
      }
      let raw: string;
      try {
        raw = await readBody(req, maxBodyBytes);
      } catch (error) {
        respond(res, 413, { ok: false, apiVersion: '1', code: 'USAGE', error: error instanceof Error ? error.message : String(error) });
        return;
      }
      let payload: unknown;
      try {
        payload = JSON.parse(raw);
      } catch {
        respond(res, 400, { ok: false, apiVersion: '1', code: 'USAGE', error: '请求体不是合法 JSON' });
        return;
      }
      const text = (payload as { text?: unknown } | null)?.text;
      if (typeof text !== 'string' || text.length === 0) {
        respond(res, 400, { ok: false, apiVersion: '1', code: 'USAGE', error: '缺少非空字符串字段 text' });
        return;
      }
      if (text.length > maxTextLength) {
        respond(res, 400, { ok: false, apiVersion: '1', code: 'USAGE', error: `文本过长（上限 ${maxTextLength} 字符）` });
        return;
      }
      try {
        const result = await send(text);
        log(`控制接口发送成功：to=${result.ownerUserId}，段数=${result.chunks}`);
        respond(res, 200, { ok: true, apiVersion: '1', ownerUserId: result.ownerUserId, chunks: result.chunks });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const code = error instanceof PushError ? pushErrorCode(error) : 'SEND_FAILED';
        const status = error instanceof PushError ? 409 : 500;
        log(`控制接口发送失败：status=${status}，${message}`);
        respond(res, status, { ok: false, apiVersion: '1', code, error: message });
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once('error', onError);
    server.listen(socketPath, () => {
      server.off('error', onError);
      server.on('error', (error) => log(`控制接口错误：${error.message}`));
      resolve();
    });
  });
  await chmod(socketPath, 0o600).catch(() => {});
  log(`控制接口已启动：${socketPath}`);

  return {
    path: socketPath,
    close: async () => {
      (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      await unlink(socketPath).catch(() => {});
      log('控制接口已关闭');
    },
  };
}
