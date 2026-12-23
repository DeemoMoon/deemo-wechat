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

test('BotStateStore prunes other owners and coalesces persistence on flush', async () => {
  const { BotStateStore, loadState } = await import('../src/state/state-store.ts');
  const dir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const store = new BotStateStore(dir, { flushDelayMs: 1 });
  store.recordContextToken('intruder@im.wechat', 'ctx-x', new Date('2026-01-01T00:00:00Z'));
  store.recordContextToken('owner@im.wechat', 'ctx-owner', new Date('2026-01-02T00:00:00Z'));
  store.setCommittedCursor('cur-9');
  store.rememberProcessed('fp-1');
  await store.flush();
  const persisted = loadState(dir);
  assert.equal(persisted.cursor, 'cur-9');
  assert.deepEqual(Object.keys(persisted.context_tokens ?? {}), ['owner@im.wechat']);
  assert.equal(persisted.context_tokens?.['owner@im.wechat']?.context_token, 'ctx-owner');
  assert.deepEqual(persisted.processed_fingerprints, ['fp-1']);
});
