import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeIlink, type FakeIlink } from './fake-ilink.ts';
import { saveState } from '../src/state/state-store.ts';
import { saveCredentials } from '../src/state/token-store.ts';

const pushCli = fileURLToPath(new URL('../src/cli/push.ts', import.meta.url));

function runPush(
  stateDir: string,
  args: string[],
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [pushCli, ...args], {
      env: { ...process.env, WECHAT_ILINK_STATE_DIR: stateDir, WECHAT_ILINK_LOG_FILE: join(stateDir, 'wechat-ilink.log') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function sentMessages(fake: FakeIlink) {
  return fake.requests
    .filter((request) => request.path === '/ilink/bot/sendmessage')
    .map(
      (request) =>
        request.body.msg as {
          to_user_id: string;
          context_token: string;
          item_list: Array<{ text_item?: { text?: string } }>;
        },
    );
}

function seedState(
  stateDir: string,
  baseUrl: string,
  updatedAt: string | undefined,
  contextToken = 'ctx-cli',
) {
  saveCredentials(stateDir, {
    botToken: 'tok-cli',
    baseUrl,
    savedAt: '2026-01-01T00:00:00.000Z',
  });
  if (updatedAt !== undefined) {
    saveState(stateDir, {
      cursor: 'cur-1',
      processed_fingerprints: [],
      context_tokens: {
        'owner@im.wechat': { context_token: contextToken, updated_at: updatedAt },
      },
    });
  }
}

test('pnpm ilink:push CLI sends a Push within the Context Token window and exits 0', async () => {
  const fake = await startFakeIlink({});
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  seedState(stateDir, fake.baseUrl, new Date(Date.now() - 60_000).toISOString());

  try {
    const result = await runPush(stateDir, ['来自 CLI 的消息']);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Push 发送成功/);
    const sent = sentMessages(fake);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to_user_id, 'owner@im.wechat');
    assert.equal(sent[0].context_token, 'ctx-cli');
    assert.equal(sent[0].item_list[0].text_item?.text, '来自 CLI 的消息');
  } finally {
    await fake.close();
  }
});

test('pnpm ilink:push CLI chunks long text', async () => {
  const fake = await startFakeIlink({});
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  seedState(stateDir, fake.baseUrl, new Date(Date.now() - 60_000).toISOString());
  const longText = 'a'.repeat(4500);

  try {
    const result = await runPush(stateDir, [longText]);
    assert.equal(result.code, 0, result.stderr);
    const sent = sentMessages(fake);
    assert.deepEqual(
      sent.map((message) => message.item_list[0].text_item?.text?.length),
      [2000, 2000, 500],
    );
    assert.equal(sent.map((message) => message.item_list[0].text_item?.text ?? '').join(''), longText);
  } finally {
    await fake.close();
  }
});

test('pnpm ilink:push CLI exits non-zero with a clear message when the Context Token is expired', async () => {
  const fake = await startFakeIlink({});
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  seedState(stateDir, fake.baseUrl, new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString());

  try {
    const result = await runPush(stateDir, ['hello']);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /过期/);
    assert.match(result.stderr, /24 小时/);
    assert.equal(sentMessages(fake).length, 0);
  } finally {
    await fake.close();
  }
});

test('pnpm ilink:push CLI exits non-zero with a clear message when no Context Token exists', async () => {
  const fake = await startFakeIlink({});
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  seedState(stateDir, fake.baseUrl, undefined);

  try {
    const result = await runPush(stateDir, ['hello']);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /Context Token/);
    assert.equal(sentMessages(fake).length, 0);
  } finally {
    await fake.close();
  }
});

test('pnpm ilink:push CLI exits non-zero with a re-login hint when credentials are missing', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));

  try {
    const result = await runPush(stateDir, ['hello']);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /pnpm ilink:login/);
  } finally {
    // no fake server needed
  }
});
