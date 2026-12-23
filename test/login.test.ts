import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeIlink } from './fake-ilink.ts';
import { login } from '../src/ilink/login.ts';
import { loadCredentials } from '../src/state/token-store.ts';

test('login shows the QR, polls until confirmed, and saves credentials', async () => {
  const fake = await startFakeIlink({
    statuses: [{ status: 'waiting' }, { status: 'confirmed', bot_token: 'tok-abc', baseurl: 'https://bot.example.test' }],
  });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const shown: string[] = [];

  try {
    const creds = await login({
      baseUrl: `${fake.baseUrl}/`,
      stateDir,
      displayQr: (content) => shown.push(content),
      pollIntervalMs: 1,
    });

    assert.deepEqual(shown, ['https://example.test/qr.png']);
    assert.equal(creds.botToken, 'tok-abc');
    assert.equal(creds.baseUrl, 'https://bot.example.test');
    assert.deepEqual(loadCredentials(stateDir), creds);
    assert.equal(fake.requests.filter((r) => r.path.startsWith('/ilink/bot/get_qrcode_status')).length, 2);
  } finally {
    await fake.close();
  }
});

test('login fails clearly when the QR code expires', async () => {
  const fake = await startFakeIlink({ statuses: [{ status: 'expired' }] });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));

  try {
    await assert.rejects(
      login({ baseUrl: fake.baseUrl, stateDir, displayQr: () => {}, pollIntervalMs: 1 }),
      /过期/,
    );
    assert.equal(loadCredentials(stateDir), null);
  } finally {
    await fake.close();
  }
});

test('login fails clearly when the QR endpoint errors', async () => {
  const fake = await startFakeIlink({
    statuses: [],
    failures: { '/ilink/bot/get_bot_qrcode': { status: 500, body: { error: 'boom' } } },
  });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));

  try {
    await assert.rejects(
      login({ baseUrl: fake.baseUrl, stateDir, displayQr: () => {}, pollIntervalMs: 1 }),
      /Failed to get login QR code: HTTP 500/,
    );
  } finally {
    await fake.close();
  }
});

test('login fails clearly when the QR response has no qrcode', async () => {
  const fake = await startFakeIlink({
    statuses: [],
    failures: { '/ilink/bot/get_bot_qrcode': { status: 200, body: {} } },
  });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));

  try {
    await assert.rejects(
      login({ baseUrl: fake.baseUrl, stateDir, displayQr: () => {}, pollIntervalMs: 1 }),
      /missing qrcode/,
    );
  } finally {
    await fake.close();
  }
});

test('login fails clearly when confirmation carries no bot_token', async () => {
  const fake = await startFakeIlink({ statuses: [{ status: 'confirmed' }] });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));

  try {
    await assert.rejects(
      login({ baseUrl: fake.baseUrl, stateDir, displayQr: () => {}, pollIntervalMs: 1 }),
      /bot_token/,
    );
    assert.equal(loadCredentials(stateDir), null);
  } finally {
    await fake.close();
  }
});

test('login times out when the QR is never confirmed', async () => {
  const fake = await startFakeIlink({ statuses: [{ status: 'waiting' }] });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));

  try {
    await assert.rejects(
      login({ baseUrl: fake.baseUrl, stateDir, displayQr: () => {}, pollIntervalMs: 1, timeoutMs: 5 }),
      /超时/,
    );
  } finally {
    await fake.close();
  }
});

test('login sends a fresh X-WECHAT-UIN on every request', async () => {
  const fake = await startFakeIlink({ statuses: [{ status: 'confirmed', bot_token: 'tok-abc', baseurl: 'https://bot.example.test' }] });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));

  try {
    await login({ baseUrl: fake.baseUrl, stateDir, displayQr: () => {}, pollIntervalMs: 1 });
    const uins = fake.requests.map((r) => String(r.headers['x-wechat-uin']));
    assert.equal(uins.length, 2);
    assert.ok(uins.every((v) => /^[A-Za-z0-9+/]+=*$/.test(v)));
    assert.notEqual(uins[0], uins[1]);
    assert.ok(fake.requests.every((r) => r.headers['authorizationtype'] === 'ilink_bot_token'));
  } finally {
    await fake.close();
  }
});

test('login can be cancelled with an AbortSignal', async () => {
  const fake = await startFakeIlink({ statuses: [{ status: 'waiting' }] });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const controller = new AbortController();
  try {
    const promise = login({
      baseUrl: fake.baseUrl,
      stateDir,
      displayQr: () => {},
      pollIntervalMs: 50,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 10);
    await assert.rejects(promise, /登录已取消/);
    assert.equal(loadCredentials(stateDir), null);
  } finally {
    await fake.close();
  }
});
