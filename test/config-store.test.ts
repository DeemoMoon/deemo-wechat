import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, saveConfig } from '../src/state/config-store.ts';

test('config defaults to empty and round-trips with owner-only permissions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  assert.deepEqual(loadConfig(dir), {});

  saveConfig(dir, { ownerUserId: 'owner@im.wechat', cwd: '/tmp/work' });

  assert.deepEqual(loadConfig(dir), { ownerUserId: 'owner@im.wechat', cwd: '/tmp/work' });
  assert.equal(statSync(join(dir, 'config.json')).mode & 0o777, 0o600);
});
