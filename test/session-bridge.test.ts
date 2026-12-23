import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionBridge } from '../src/extension/session-bridge.ts';
import type { SessionInfo } from '../src/extension/sessions.ts';

const info = (id: string): SessionInfo => ({ id, path: `/tmp/${id}.jsonl`, cwd: '/tmp', updatedAt: 1 });

test('SessionBridge keeps only the latest pending switch and consumes it once', () => {
  const bridge = new SessionBridge();
  const first = bridge.schedule(info('a'));
  const second = bridge.schedule(info('b'));
  assert.equal(bridge.pendingToken, second);
  assert.equal(bridge.take(first), undefined);
  assert.equal(bridge.take(second)?.id, 'b');
  assert.equal(bridge.pendingToken, undefined);
  assert.equal(bridge.take(second), undefined);
});

test('SessionBridge clear drops any pending switch', () => {
  const bridge = new SessionBridge();
  bridge.schedule(info('a'));
  bridge.clear();
  assert.equal(bridge.pendingToken, undefined);
});
