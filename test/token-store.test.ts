import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCredentials, projectStateDir, resolveStateDir, saveCredentials } from '../src/state/token-store.ts';

test('credentials round-trip and stay private to the owner', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  chmodSync(dir, 0o755);
  const creds = {
    botToken: 'tok-123',
    baseUrl: 'https://ilink.example.test',
    savedAt: '2026-01-01T00:00:00.000Z',
  };

  saveCredentials(dir, creds);

  assert.deepEqual(loadCredentials(dir), creds);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(join(dir, 'token.json')).mode & 0o777, 0o600);
});

test('loadCredentials returns null when no credentials are stored', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  assert.equal(loadCredentials(dir), null);
});

test('projectStateDir isolates projects under projects/ with deterministic slug and hash', () => {
  const root = mkdtempSync(join(tmpdir(), 'ilink-root-'));
  const projectA = join(root, 'alpha');
  const projectB = join(root, 'beta');
  mkdirSync(projectA);
  mkdirSync(projectB);

  const dirA = projectStateDir(projectA, root);
  const dirB = projectStateDir(projectB, root);

  assert.equal(dirA, projectStateDir(projectA, root));
  assert.notEqual(dirA, dirB);
  assert.match(dirA, /[\\/]projects[\\/]alpha-[0-9a-f]{12}$/);
  assert.match(dirB, /[\\/]projects[\\/]beta-[0-9a-f]{12}$/);
});

test('resolveStateDir honors WECHAT_ILINK_STATE_DIR override', () => {
  const root = mkdtempSync(join(tmpdir(), 'ilink-root-'));
  const previous = process.env.WECHAT_ILINK_STATE_DIR;
  try {
    process.env.WECHAT_ILINK_STATE_DIR = join(root, 'custom');
    assert.equal(resolveStateDir('/some/project', root), join(root, 'custom'));
    delete process.env.WECHAT_ILINK_STATE_DIR;
    assert.match(resolveStateDir('/some/project', root), /[\\/]projects[\\/]project-[0-9a-f]{12}$/);
  } finally {
    if (previous === undefined) delete process.env.WECHAT_ILINK_STATE_DIR;
    else process.env.WECHAT_ILINK_STATE_DIR = previous;
  }
});
