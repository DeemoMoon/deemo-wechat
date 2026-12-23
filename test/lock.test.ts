import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireLock, releaseLock } from '../src/state/lock.ts';

test('only one channel instance can hold the lock at a time', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  acquireLock(dir);
  try {
    assert.throws(() => acquireLock(dir), /另一个实例/);
  } finally {
    releaseLock(dir);
  }
  acquireLock(dir);
  releaseLock(dir);
});

test('a stale lock left by a dead process is reclaimed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  acquireLock(dir);
  writeFileSync(join(dir, 'lock'), '999999999');
  acquireLock(dir);
  releaseLock(dir);
});
