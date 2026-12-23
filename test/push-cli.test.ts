import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PushError } from '../src/bridge/push.ts';
import { startFakeIlink } from './fake-ilink.ts';
import { startControlServer } from '../src/extension/control-server.ts';
import { saveConfig } from '../src/state/config-store.ts';
import { saveState } from '../src/state/state-store.ts';
import { saveCredentials } from '../src/state/token-store.ts';

const cliPath = fileURLToPath(new URL('../src/cli/push.ts', import.meta.url));

function runPush(stateDir: string, args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      env: {
        ...process.env,
        WECHAT_ILINK_STATE_DIR: stateDir,
        WECHAT_ILINK_LOG_FILE: join(stateDir, 'wechat-ilink.log'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function seedState(stateDir: string, baseUrl: string, updatedAt: string): void {
  saveCredentials(stateDir, {
    botToken: 'tok-cli',
    baseUrl,
    savedAt: new Date().toISOString(),
  });
  saveConfig(stateDir, { owner_user_id: 'owner@im.wechat' });
  saveState(stateDir, {
    cursor: '',
    processed_fingerprints: [],
    context_tokens: { 'owner@im.wechat': { context_token: 'ctx-cli', updated_at: updatedAt } },
  });
}

test('wechat:push uses the extension control socket first when available', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const sent: string[] = [];
  const server = await startControlServer({
    socketPath: join(stateDir, 'control.sock'),
    send: async (text) => {
      sent.push(text);
      return { ownerUserId: 'owner@im.wechat', chunks: 1 };
    },
  });
  try {
    const result = await runPush(stateDir, ['你好', '来自', '脚本']);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /已通过微信通道发送/);
    assert.deepEqual(sent, ['你好 来自 脚本']);
  } finally {
    await server.close();
  }
});

test('wechat:push does not fall back when the control interface rejects with 409', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const server = await startControlServer({
    socketPath: join(stateDir, 'control.sock'),
    send: async () => {
      throw new PushError('Context Token 已过期（超过 24 小时窗口）');
    },
  });
  try {
    const result = await runPush(stateDir, ['hello']);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /过期/);
  } finally {
    await server.close();
  }
});

test('wechat:push falls back to direct iLink send when no control socket is available', async () => {
  const fake = await startFakeIlink({ updates: [] });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  seedState(stateDir, fake.baseUrl, new Date().toISOString());
  try {
    const result = await runPush(stateDir, ['fallback', 'hello']);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Push 发送成功/);
    const sent = fake.requests
      .filter((r) => r.path === '/ilink/bot/sendmessage')
      .map((r) => r.body.msg as any);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].item_list[0].text_item.text, 'fallback hello');
    assert.equal(sent[0].context_token, 'ctx-cli');
  } finally {
    await fake.close();
  }
});

test('wechat:push falls back and reports an explicit error when the token is expired', async () => {
  const fake = await startFakeIlink({ updates: [] });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  seedState(stateDir, fake.baseUrl, new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString());
  try {
    const result = await runPush(stateDir, ['too', 'late']);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /过期/);
    assert.equal(fake.requests.filter((r) => r.path === '/ilink/bot/sendmessage').length, 0);
  } finally {
    await fake.close();
  }
});
