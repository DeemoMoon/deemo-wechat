import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveCredentials, loadCredentials } from '../src/state/token-store.ts';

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
