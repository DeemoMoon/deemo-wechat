import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanupLegacyState, projectStateDir, resolveStateDir } from '../src/state/state-dir.ts';
import { loadCredentials, saveCredentials } from '../src/state/token-store.ts';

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
  const sameNameA = join(root, 'a', 'shared');
  const sameNameB = join(root, 'b', 'shared');
  const chineseProject = join(root, '我的项目');
  for (const dir of [projectA, projectB, sameNameA, sameNameB, chineseProject]) mkdirSync(dir, { recursive: true });

  const dirA = projectStateDir(projectA, root);
  const dirB = projectStateDir(projectB, root);
  const dirSharedA = projectStateDir(sameNameA, root);
  const dirSharedB = projectStateDir(sameNameB, root);
  const dirChinese = projectStateDir(chineseProject, root);

  assert.equal(dirA, projectStateDir(projectA, root));
  assert.equal(dirA, resolveStateDir(projectA, root));
  assert.notEqual(dirA, dirB);
  assert.notEqual(dirSharedA, dirSharedB);
  assert.match(dirA, /[\\/]projects[\\/]alpha-[0-9a-f]{12}$/);
  assert.match(dirB, /[\\/]projects[\\/]beta-[0-9a-f]{12}$/);
  assert.match(dirChinese, /[\\/]projects[\\/]我的项目-[0-9a-f]{12}$/);
});

test('projectStateDir canonicalizes symlinked project paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'ilink-root-'));
  const real = join(root, 'real-project');
  const link = join(root, 'link-project');
  mkdirSync(real);
  symlinkSync(real, link);

  assert.equal(projectStateDir(link, root), projectStateDir(real, root));
});

test('resolveStateDir honors absolute, relative, and home WECHAT_ILINK_STATE_DIR overrides', () => {
  const root = mkdtempSync(join(tmpdir(), 'ilink-root-'));
  const project = join(root, 'project');
  mkdirSync(project);
  const previous = process.env.WECHAT_ILINK_STATE_DIR;
  try {
    process.env.WECHAT_ILINK_STATE_DIR = join(root, 'custom');
    assert.equal(resolveStateDir(project, root), join(root, 'custom'));

    process.env.WECHAT_ILINK_STATE_DIR = 'relative-state';
    assert.equal(resolveStateDir(project, root), join(project, 'relative-state'));

    process.env.WECHAT_ILINK_STATE_DIR = '~/wechat-state';
    assert.equal(resolveStateDir(project, root), join(process.env.HOME ?? '', 'wechat-state'));

    delete process.env.WECHAT_ILINK_STATE_DIR;
    assert.match(resolveStateDir(project, root), /[\\/]projects[\\/]project-[0-9a-f]{12}$/);
  } finally {
    if (previous === undefined) delete process.env.WECHAT_ILINK_STATE_DIR;
    else process.env.WECHAT_ILINK_STATE_DIR = previous;
  }
});

test('cleanupLegacyState removes legacy flat files and keeps projects/', () => {
  const root = mkdtempSync(join(tmpdir(), 'ilink-root-'));
  const projects = join(root, 'projects', 'keep');
  mkdirSync(projects, { recursive: true });
  for (const name of ['token.json', 'config.json', 'state.json', 'wechat-ilink.log', 'lock', 'control.sock']) {
    writeFileSync(join(root, name), 'legacy');
  }
  const removed = cleanupLegacyState(root);
  assert.deepEqual(removed.sort(), ['config.json', 'control.sock', 'lock', 'state.json', 'token.json', 'wechat-ilink.log'].sort());
  for (const name of removed) assert.equal(existsSync(join(root, name)), false);
  assert.equal(existsSync(projects), true);
});
