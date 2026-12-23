import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PushError } from '../src/bridge/push.ts';
import { startControlServer } from '../src/extension/control-server.ts';

function postSend(socketPath: string, payload: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath,
        path: '/send',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let body: any = raw;
          try {
            body = JSON.parse(raw);
          } catch {
            // keep raw
          }
          resolve({ status: res.statusCode ?? 0, body });
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

test('control server sends text over a 0600 Unix socket and validates requests', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ilink-control-'));
  const socketPath = join(dir, 'control.sock');
  const sent: string[] = [];
  const server = await startControlServer({
    socketPath,
    maxBodyBytes: 64,
    maxTextLength: 20,
    send: async (text) => {
      if (text === 'expired') throw new PushError('Context Token 已过期（超过 24 小时窗口）');
      sent.push(text);
      return { ownerUserId: 'owner@im.wechat', chunks: 2 };
    },
  });
  try {
    assert.equal(statSync(socketPath).mode & 0o777, 0o600);

    const ok = await postSend(socketPath, JSON.stringify({ text: 'hello' }));
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, { ok: true, apiVersion: '1', ownerUserId: 'owner@im.wechat', chunks: 2 });
    assert.deepEqual(sent, ['hello']);

    const expired = await postSend(socketPath, JSON.stringify({ text: 'expired' }));
    assert.equal(expired.status, 409);
    assert.equal(expired.body.code, 'TOKEN_EXPIRED');
    assert.match(expired.body.error, /过期/);

    const badJson = await postSend(socketPath, '{oops');
    assert.equal(badJson.status, 400);

    const empty = await postSend(socketPath, JSON.stringify({ text: '' }));
    assert.equal(empty.status, 400);

    const tooLong = await postSend(socketPath, JSON.stringify({ text: 'x'.repeat(30) }));
    assert.equal(tooLong.status, 400);

    const tooBig = await postSend(socketPath, JSON.stringify({ text: 'y'.repeat(100) }));
    assert.equal(tooBig.status, 413);
  } finally {
    await server.close();
  }
  assert.equal(existsSync(socketPath), false);
});
