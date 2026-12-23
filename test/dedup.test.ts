import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_PROCESSED_FINGERPRINTS,
  messageFingerprint,
  rememberFingerprint,
} from '../src/bridge/dedup.ts';
import type { InboundMessage } from '../src/ilink/client.ts';

function message(overrides: Partial<InboundMessage> = {}): InboundMessage {
  return {
    fromUserId: 'owner@im.wechat',
    toUserId: 'bot@im.bot',
    messageType: 1,
    contextToken: 'ctx-1',
    items: [{ type: 1, text: 'hi' }],
    ...overrides,
  };
}

test('messageFingerprint uses the message id when present', () => {
  const first = messageFingerprint(message({ messageId: 'm-1' }));
  const sameIdWithOtherContent = messageFingerprint(
    message({ messageId: 'm-1', items: [{ type: 1, text: 'changed' }] }),
  );
  assert.equal(first, sameIdWithOtherContent);
  assert.notEqual(first, messageFingerprint(message({ messageId: 'm-2' })));
});

test('messageFingerprint falls back to from_user_id + timestamp + content hash', () => {
  const base = message({ timestamp: '100' });
  assert.equal(messageFingerprint(base), messageFingerprint(message({ timestamp: '100' })));
  assert.notEqual(messageFingerprint(base), messageFingerprint(message({ timestamp: '101' })));
  assert.notEqual(
    messageFingerprint(base),
    messageFingerprint(message({ timestamp: '100', items: [{ type: 1, text: 'bye' }] })),
  );
  assert.notEqual(
    messageFingerprint(base),
    messageFingerprint(message({ timestamp: '100', fromUserId: 'other@im.wechat' })),
  );
});

test('rememberFingerprint keeps only the most recent unique fingerprints', () => {
  let fingerprints: string[] = [];
  for (let index = 0; index < MAX_PROCESSED_FINGERPRINTS + 5; index += 1) {
    fingerprints = rememberFingerprint(fingerprints, `fp-${index}`);
  }
  assert.equal(fingerprints.length, MAX_PROCESSED_FINGERPRINTS);
  assert.equal(fingerprints[0], 'fp-5');
  assert.equal(fingerprints[fingerprints.length - 1], `fp-${MAX_PROCESSED_FINGERPRINTS + 4}`);

  const moved = rememberFingerprint(fingerprints, 'fp-10');
  assert.equal(moved.length, MAX_PROCESSED_FINGERPRINTS);
  assert.equal(moved[moved.length - 1], 'fp-10');
  assert.equal(new Set(moved).size, MAX_PROCESSED_FINGERPRINTS);
});
