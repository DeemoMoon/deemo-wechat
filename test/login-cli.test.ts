import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeIlink } from './fake-ilink.ts';
import { loadCredentials } from '../src/state/token-store.ts';

const loginCli = fileURLToPath(new URL('../src/cli/login.ts', import.meta.url));

function runLogin(baseUrl: string, stateDir: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [loginCli], {
      env: {
        ...process.env,
        WECHAT_ILINK_BASE_URL: baseUrl,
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

test('pnpm ilink:login CLI renders the QR and saves credentials', async () => {
  const fake = await startFakeIlink({ statuses: [{ status: 'confirmed', bot_token: 'tok-cli', baseurl: 'https://bot.example.test' }] });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));

  try {
    const result = await runLogin(fake.baseUrl, stateDir);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /登录成功/);
    assert.ok(result.stdout.length > 50, 'expected a rendered QR in stdout');
    assert.equal(loadCredentials(stateDir)?.botToken, 'tok-cli');
  } finally {
    await fake.close();
  }
});

test('pnpm ilink:login CLI exits non-zero with a clear message when the QR expires', async () => {
  const fake = await startFakeIlink({ statuses: [{ status: 'expired' }] });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));

  try {
    const result = await runLogin(fake.baseUrl, stateDir);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /过期/);
    assert.equal(loadCredentials(stateDir), null);
  } finally {
    await fake.close();
  }
});
