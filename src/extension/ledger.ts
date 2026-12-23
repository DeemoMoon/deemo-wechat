import { messageFingerprint } from '../bridge/dedup.ts';
import type { InboundMessage } from '../ilink/client.ts';
import type { BotStateStore } from '../state/state-store.ts';

export interface LedgerItem {
  message: InboundMessage;
  fingerprint: string;
  receivedAt: Date;
  cursorCheckpoint?: string;
  attempt: number;
  retryAt: number;
}

export interface InboundLedgerOptions {
  maxQueue?: number;
  retryDelayMs?: number;
}

/** Owns the Inbound queue, Cursor commit rule, retry policy, and fingerprint bookkeeping. */
export class InboundLedger {
  private queue: LedgerItem[] = [];
  private polledCursor: string;
  private readonly store: BotStateStore;
  private readonly maxQueue: number;
  private readonly retryDelayMs: number;

  constructor(store: BotStateStore, options: InboundLedgerOptions = {}) {
    this.store = store;
    this.polledCursor = store.cursor;
    this.maxQueue = options.maxQueue ?? 100;
    this.retryDelayMs = options.retryDelayMs ?? 1000;
  }

  get committedCursor(): string {
    return this.store.cursor;
  }

  get queueLength(): number {
    return this.queue.length;
  }

  get lastPolledCursor(): string {
    return this.polledCursor;
  }

  get hasCapacity(): boolean {
    return this.queue.length < this.maxQueue;
  }

  hasPendingRetry(now: number = Date.now()): number | undefined {
    const head = this.queue[0];
    if (!head || head.retryAt <= now) return undefined;
    return head.retryAt - now;
  }

  accept(msgs: InboundMessage[], newCursor: string, receivedAt: Date = new Date()): boolean {
    if (this.queue.length > 0 && this.queue.length + msgs.length > this.maxQueue) return false;
    this.polledCursor = newCursor;
    const lastIndex = msgs.length - 1;
    msgs.forEach((message, index) => {
      this.queue.push({
        message,
        fingerprint: messageFingerprint(message, `${newCursor}#${index}`),
        receivedAt,
        cursorCheckpoint: index === lastIndex ? newCursor : undefined,
        attempt: 0,
        retryAt: 0,
      });
    });
    return true;
  }

  isDuplicate(item: LedgerItem): boolean {
    return this.store.isProcessed(item.fingerprint);
  }

  nextItem(now: number = Date.now()): LedgerItem | undefined {
    const head = this.queue[0];
    if (!head || head.retryAt > now) return undefined;
    return this.queue.shift();
  }

  /** Mark an item handled; `remember` is false for ignored non-Owner items. */
  complete(item: LedgerItem, options: { remember?: boolean } = {}): void {
    if (options.remember !== false) this.store.rememberProcessed(item.fingerprint);
    if (item.cursorCheckpoint !== undefined) this.store.setCommittedCursor(item.cursorCheckpoint);
    this.advanceIdleCursor();
  }

  /** Put a failed item back at the front without advancing the Cursor past it. */
  fail(item: LedgerItem, now: number = Date.now()): number {
    const attempt = item.attempt + 1;
    const delay = this.retryDelayMs * 2 ** Math.min(attempt - 1, 6);
    this.queue.unshift({ ...item, attempt, retryAt: now + delay });
    return delay;
  }

  /** Only advance past polled Cursor when nothing is queued/retrying. */
  advanceIdleCursor(): void {
    if (this.queue.length > 0) return;
    if (this.polledCursor !== this.store.cursor) this.store.setCommittedCursor(this.polledCursor);
  }

  clear(): void {
    this.queue = [];
  }
}
