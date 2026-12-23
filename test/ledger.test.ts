import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InboundLedger } from '../src/extension/ledger.ts';
import { BotStateStore, loadState } from '../src/state/state-store.ts';
import type { InboundMessage } from '../src/ilink/client.ts';

function msg(text: string, extra: Partial<InboundMessage> = {}): InboundMessage {
  return {
    fromUserId: 'owner@im.wechat',
    toUserId: 'bot@im.bot',
    messageType: 1,
    contextToken: 'ctx',
    items: [{ type: 1, text }],
    ...extra,
  };
}

function storeFor() {
  const dir = mkdtempSync(join(tmpdir(), 'ilink-ledger-'));
  return { dir, store: new BotStateStore(dir, { flushDelayMs: 1 }) };
}

test('failed Inbound is retried without advancing the committed Cursor past it', async () => {
  const { store } = storeFor();
  const ledger = new InboundLedger(store, { retryDelayMs: 5 });
  ledger.accept([msg('first'), msg('second')], 'cur-1');

  const first = ledger.nextItem()!;
  ledger.fail(first, 1000);
  assert.equal(ledger.committedCursor, '');
  assert.equal(ledger.queueLength, 2);
  assert.equal(ledger.hasPendingRetry(1000), 5);

  const retried = ledger.nextItem(1006)!;
  assert.equal(retried.message.items[0].text, 'first');
  ledger.complete(retried);
  assert.equal(ledger.committedCursor, '');

  const second = ledger.nextItem()!;
  assert.equal(second.message.items[0].text, 'second');
  ledger.complete(second);
  assert.equal(ledger.committedCursor, 'cur-1');
  await store.flush();
  assert.equal(loadState((store as any).dir).cursor, 'cur-1');
});

test('identical texts without id or timestamp in different batches do not collide', () => {
  const { store } = storeFor();
  const ledger = new InboundLedger(store);
  ledger.accept([msg('same')], 'cur-1');
  ledger.accept([msg('same')], 'cur-2');
  const first = ledger.nextItem()!;
  const second = ledger.nextItem()!;
  assert.notEqual(first.fingerprint, second.fingerprint);
});

test('queue capacity stops accepting new Inbounds until space frees', () => {
  const { store } = storeFor();
  const ledger = new InboundLedger(store, { maxQueue: 1 });
  assert.equal(ledger.hasCapacity, true);
  ledger.accept([msg('one')], 'cur-1');
  assert.equal(ledger.hasCapacity, false);
  ledger.complete(ledger.nextItem()!);
  assert.equal(ledger.hasCapacity, true);
});

test('ignored items can advance the Cursor without being remembered for dedup', () => {
  const { store } = storeFor();
  const ledger = new InboundLedger(store);
  ledger.accept([msg('ignore')], 'cur-1');
  const item = ledger.nextItem()!;
  ledger.complete(item, { remember: false });
  assert.equal(ledger.committedCursor, 'cur-1');
  assert.equal(store.fingerprints.length, 0);
});
