import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, resolveCwd, saveConfig } from '../src/state/config-store.ts';

test('config defaults to empty and round-trips with owner-only permissions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  assert.deepEqual(loadConfig(dir), {});

  saveConfig(dir, { owner_user_id: 'owner@im.wechat', cwd: '/tmp/work' });

  assert.deepEqual(loadConfig(dir), { owner_user_id: 'owner@im.wechat', cwd: '/tmp/work' });
  assert.equal(statSync(join(dir, 'config.json')).mode & 0o777, 0o600);
});

test('a corrupt config file fails with a clear message', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  writeFileSync(join(dir, 'config.json'), '{ not json');
  assert.throws(() => loadConfig(dir), /状态文件损坏/);
});

test('cwd resolves from config and defaults to /home/sunqiulei', () => {
  assert.equal(resolveCwd({}), '/home/sunqiulei');
  assert.equal(resolveCwd({ cwd: '/tmp/work' }), '/tmp/work');
});
