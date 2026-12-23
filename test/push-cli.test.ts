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
import { resolveStateDir } from '../src/state/state-dir.ts';
import { saveCredentials } from '../src/state/token-store.ts';

const cliPath = fileURLToPath(new URL('../src/cli/push.ts', import.meta.url));

function runPush(stateDir: string, args: string[], input?: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      env: {
        ...process.env,
        WECHAT_ILINK_STATE_DIR: stateDir,
        WECHAT_ILINK_LOG_FILE: join(stateDir, 'wechat-ilink.log'),
      },
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout!.on('data', (chunk) => (stdout += chunk));
    child.stderr!.on('data', (chunk) => (stderr += chunk));
    if (input !== undefined) child.stdin!.end(input);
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
    assert.match(result.stderr, /expired/i);
    assert.equal(fake.requests.filter((r) => r.path === '/ilink/bot/sendmessage').length, 0);
  } finally {
    await fake.close();
  }
});

test('wechat-push --json --stdin returns machine-readable JSON via the socket', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const sent: string[] = [];
  const server = await startControlServer({
    socketPath: join(stateDir, 'control.sock'),
    send: async (text) => {
      sent.push(text);
      return { ownerUserId: 'owner@im.wechat', chunks: 2 };
    },
  });
  try {
    const result = await runPush(stateDir, ['--json', '--stdin'], '第一行\n第二行\n');
    assert.equal(result.code, 0, result.stderr);
    const payload = JSON.parse(result.stdout.trim());
    assert.deepEqual(payload, {
      ok: true,
      apiVersion: '1',
      via: 'socket',
      ownerUserId: 'owner@im.wechat',
      chunks: 2,
    });
    assert.deepEqual(sent, ['第一行\n第二行']);
    assert.doesNotMatch(result.stdout, /本地通道/);
  } finally {
    await server.close();
  }
});

test('wechat-push --json reports exit code 3 and code for a 409 rejection without falling back', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const server = await startControlServer({
    socketPath: join(stateDir, 'control.sock'),
    send: async () => {
      throw new PushError('Context Token 已过期（超过 24 小时窗口）');
    },
  });
  try {
    const result = await runPush(stateDir, ['--json', '--stdin'], 'hello');
    assert.equal(result.code, 3);
    const payload = JSON.parse(result.stdout.trim());
    assert.equal(payload.ok, false);
    assert.equal(payload.code, 'TOKEN_EXPIRED');
    assert.equal(payload.via, 'socket');
  } finally {
    await server.close();
  }
});

test('wechat-push --json falls back to direct send and reports via=direct', async () => {
  const fake = await startFakeIlink({ updates: [] });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  seedState(stateDir, fake.baseUrl, new Date().toISOString());
  try {
    const result = await runPush(stateDir, ['--json', '--stdin'], 'direct json');
    assert.equal(result.code, 0, result.stderr);
    const payload = JSON.parse(result.stdout.trim());
    assert.equal(payload.ok, true);
    assert.equal(payload.apiVersion, '1');
    assert.equal(payload.via, 'direct');
    assert.equal(payload.chunks, 1);
    assert.equal(fake.requests.filter((r) => r.path === '/ilink/bot/sendmessage').length, 1);
  } finally {
    await fake.close();
  }
});

test('wechat-push --direct skips the control socket even when it is available', async () => {
  const fake = await startFakeIlink({ updates: [] });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  seedState(stateDir, fake.baseUrl, new Date().toISOString());
  const socketSent: string[] = [];
  const server = await startControlServer({
    socketPath: join(stateDir, 'control.sock'),
    send: async (text) => {
      socketSent.push(text);
      return { ownerUserId: 'owner@im.wechat', chunks: 1 };
    },
  });
  try {
    const result = await runPush(stateDir, ['--json', '--direct', '--stdin'], 'skip socket');
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout.trim()).via, 'direct');
    assert.deepEqual(socketSent, []);
  } finally {
    await server.close();
    await fake.close();
  }
});

test('wechat-push --json reports USAGE with exit 2, and supports --help/--version/--capabilities', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const usage = await runPush(stateDir, ['--json']);
  assert.equal(usage.code, 2);
  assert.equal(JSON.parse(usage.stdout.trim()).code, 'USAGE');

  const help = await runPush(stateDir, ['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /用法：/);
  assert.match(help.stdout, /docs\/external-api\.md/);

  const version = await runPush(stateDir, ['--version']);
  assert.equal(version.code, 0);
  assert.match(version.stdout, /wechat-push .*apiVersion 1/);

  const caps = await runPush(stateDir, ['--capabilities']);
  assert.equal(caps.code, 0);
  const manifest = JSON.parse(caps.stdout);
  assert.equal(manifest.name, 'wechat-push');
  assert.equal(manifest.apiVersion, '1');
  assert.deepEqual(manifest.transports, ['unix-socket', 'direct-cli']);
  assert.ok(manifest.errorCodes.includes('TOKEN_EXPIRED'));
  assert.equal(manifest.exitCodes.validation, 3);
  assert.equal(manifest.socketPath, join(stateDir, 'control.sock'));
});

test('wechat-push resolves the project state dir from cwd when no override is set', async () => {
  const projectDir = mkdtempSync(join(tmpdir(), 'ilink-project-'));
  const env = { ...process.env };
  delete env.WECHAT_ILINK_STATE_DIR;
  delete env.WECHAT_ILINK_LOG_FILE;
  const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [cliPath, '--capabilities'], { cwd: projectDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout!.on('data', (chunk) => (stdout += chunk));
    child.stderr!.on('data', (chunk) => (stderr += chunk));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
  assert.equal(result.code, 0, result.stderr);
  const manifest = JSON.parse(result.stdout);
  assert.equal(manifest.stateDir, resolveStateDir(projectDir));
  assert.equal(manifest.socketPath, join(manifest.stateDir, 'control.sock'));
});
