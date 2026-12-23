import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadState, saveState } from '../src/state/state-store.ts';

test('state round-trips Cursor and fingerprints with owner-only permissions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  assert.deepEqual(loadState(dir), { cursor: '', processed_fingerprints: [] });
  chmodSync(dir, 0o755);

  saveState(dir, { cursor: 'cur-1', processed_fingerprints: ['id:m1'] });

  assert.deepEqual(loadState(dir), { cursor: 'cur-1', processed_fingerprints: ['id:m1'] });
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(join(dir, 'state.json')).mode & 0o777, 0o600);
});

test('state persists per-Owner Context Tokens with timestamps without losing Cursor or fingerprints', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const contextTokens = {
    'owner@im.wechat': { context_token: 'ctx-1', updated_at: '2026-01-02T03:04:05.000Z' },
  };

  saveState(dir, { cursor: 'cur-1', processed_fingerprints: ['id:m1'], context_tokens: contextTokens });

  assert.deepEqual(loadState(dir), {
    cursor: 'cur-1',
    processed_fingerprints: ['id:m1'],
    context_tokens: contextTokens,
  });
  assert.equal(statSync(join(dir, 'state.json')).mode & 0o777, 0o600);
});

test('a corrupt state file fails with a clear message', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  writeFileSync(join(dir, 'state.json'), '{ not json');
  assert.throws(() => loadState(dir), /状态文件损坏/);
});
