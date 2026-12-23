import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionBridge } from '../src/extension/session-bridge.ts';
import type { SessionInfo } from '../src/extension/sessions.ts';

const info = (id: string): SessionInfo => ({ id, path: `/tmp/${id}.jsonl`, cwd: '/tmp', updatedAt: 1 });

test('SessionBridge keeps only the latest pending switch and consumes it once', () => {
  const bridge = new SessionBridge();
  const first = bridge.schedule(info('a'));
  const second = bridge.schedule(info('b'));
  assert.equal(bridge.nextDispatchToken, second);
  bridge.markDispatched(second);
  assert.equal(bridge.nextDispatchToken, undefined);
  assert.equal(bridge.takeEntry(first), undefined);
  assert.equal(bridge.takeEntry(second)?.session.id, 'b');
  assert.equal(bridge.nextDispatchToken, undefined);
  assert.equal(bridge.takeEntry(second), undefined);
});

test('SessionBridge records create action and Push intent', () => {
  const bridge = new SessionBridge();
  const token = bridge.schedule(info('created'), { action: 'create', pushToWechat: true });
  const entry = bridge.takeEntry(token);
  assert.equal(entry?.session.id, 'created');
  assert.equal(entry?.action, 'create');
  assert.equal(entry?.pushToWechat, true);
  assert.equal(bridge.takeEntry(token), undefined);
});

test('SessionBridge clear drops any pending switch', () => {
  const bridge = new SessionBridge();
  bridge.schedule(info('a'));
  bridge.clear();
  assert.equal(bridge.nextDispatchToken, undefined);
});
