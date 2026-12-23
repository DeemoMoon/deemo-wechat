import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTEXT_TOKEN_WINDOW_MS,
  isContextTokenExpired,
  resolveOwnerContextToken,
} from '../src/bridge/push.ts';

test('Context Token expiry enforces the 24-hour window and rejects invalid timestamps', () => {
  const now = Date.parse('2026-01-02T00:00:00.000Z');
  assert.equal(
    isContextTokenExpired(new Date(now - CONTEXT_TOKEN_WINDOW_MS + 1000).toISOString(), now),
    false,
  );
  assert.equal(
    isContextTokenExpired(new Date(now - CONTEXT_TOKEN_WINDOW_MS - 1000).toISOString(), now),
    true,
  );
  assert.equal(isContextTokenExpired('not-a-date', now), true);
});

test('Owner resolution prefers configured owner_user_id and falls back to the stored Context Token owner', () => {
  const now = Date.parse('2026-01-02T00:00:00.000Z');
  const updatedAt = new Date(now - 1000).toISOString();
  const state = {
    cursor: '',
    processed_fingerprints: [],
    context_tokens: {
      'owner-a@im.wechat': { context_token: 'ctx-a', updated_at: updatedAt },
      'owner-b@im.wechat': { context_token: 'ctx-b', updated_at: new Date(now - 2000).toISOString() },
    },
  };

  assert.equal(resolveOwnerContextToken(state, 'owner-b@im.wechat', now).contextToken, 'ctx-b');
  assert.equal(resolveOwnerContextToken(state, undefined, now).ownerUserId, 'owner-a@im.wechat');
  assert.throws(
    () => resolveOwnerContextToken(state, 'missing@im.wechat', now),
    /has no Context Token/,
  );
});
