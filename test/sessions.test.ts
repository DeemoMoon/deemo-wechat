import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionFile, formatSessionList, listSessions, resolveSession } from '../src/extension/sessions.ts';

test('createSessionFile writes a switchable session file with cwd and name', async () => {
  const sessionDir = mkdtempSync(join(tmpdir(), 'pi-sessions-'));
  const cwd = mkdtempSync(join(tmpdir(), 'pi-cwd-'));

  const created = await createSessionFile({ cwd, name: '项目 A', sessionDir });

  assert.equal(created.cwd, cwd);
  assert.equal(created.name, '项目 A');
  const listed = await listSessions({ roots: [sessionDir] });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, created.id);
  assert.equal(listed[0].path, created.path);
  assert.match(formatSessionList(listed, created.path), /项目 A/);
  assert.equal((await resolveSession(created.id.slice(0, 8), listed))?.path, created.path);
  assert.equal((await resolveSession('项目 A', listed))?.path, created.path);
  assert.equal((await resolveSession(created.path, listed))?.path, created.path);
});

test('createSessionFile rejects a missing cwd and resolveSession returns nothing for unknown ids', async () => {
  const sessionDir = mkdtempSync(join(tmpdir(), 'pi-sessions-'));
  await assert.rejects(createSessionFile({ cwd: join(sessionDir, 'missing'), sessionDir }), /工作目录/);
  assert.equal(await resolveSession('deadbeef', []), undefined);
});

test('listSessions ignores files without a session header', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-sessions-'));
  writeFileSync(join(dir, 'bad.jsonl'), '{"type":"message"}\n');
  assert.deepEqual(await listSessions({ roots: [dir] }), []);
});
