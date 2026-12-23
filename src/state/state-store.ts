import { rememberFingerprint } from '../bridge/dedup.ts';
import { readPrivateJson, writePrivateJson, writePrivateJsonAsync } from './private-json.ts';

export interface ContextTokenRecord {
  context_token: string;
  updated_at: string;
}

export interface ReminderState {
  reminded_for?: string;
  awaiting_refresh?: boolean;
}

export interface BotState {
  cursor: string;
  processed_fingerprints: string[];
  context_tokens?: Record<string, ContextTokenRecord>;
  reminder?: ReminderState;
}

export const MAX_PROCESSED_FINGERPRINTS = 200;

function loadContextTokens(raw: unknown): Record<string, ContextTokenRecord> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const tokens: Record<string, ContextTokenRecord> = {};
  for (const [ownerUserId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const record = value as Partial<ContextTokenRecord>;
    if (typeof record.context_token !== 'string' || typeof record.updated_at !== 'string') continue;
    tokens[ownerUserId] = { context_token: record.context_token, updated_at: record.updated_at };
  }
  return Object.keys(tokens).length > 0 ? tokens : undefined;
}

export function loadState(dir: string): BotState {
  const stored = readPrivateJson<Partial<BotState>>(dir, 'state.json');
  if (!stored) return { cursor: '', processed_fingerprints: [] };
  const contextTokens = loadContextTokens(stored.context_tokens);
  const rawReminder = (stored as Partial<BotState>).reminder;
  const reminder: ReminderState | undefined =
    rawReminder && typeof rawReminder === 'object'
      ? {
          ...(typeof rawReminder.reminded_for === 'string' ? { reminded_for: rawReminder.reminded_for } : {}),
          ...(typeof rawReminder.awaiting_refresh === 'boolean' ? { awaiting_refresh: rawReminder.awaiting_refresh } : {}),
        }
      : undefined;
  return {
    cursor: typeof stored.cursor === 'string' ? stored.cursor : '',
    processed_fingerprints: Array.isArray(stored.processed_fingerprints)
      ? stored.processed_fingerprints.filter((value): value is string => typeof value === 'string')
      : [],
    ...(contextTokens ? { context_tokens: contextTokens } : {}),
    ...(reminder && (reminder.reminded_for !== undefined || reminder.awaiting_refresh !== undefined) ? { reminder } : {}),
  };
}

export function saveState(dir: string, state: BotState): void {
  writePrivateJson(dir, 'state.json', {
    cursor: state.cursor,
    processed_fingerprints: state.processed_fingerprints,
    ...(state.context_tokens && Object.keys(state.context_tokens).length > 0
      ? { context_tokens: state.context_tokens }
      : {}),
    ...(state.reminder && (state.reminder.reminded_for !== undefined || state.reminder.awaiting_refresh !== undefined)
      ? { reminder: state.reminder }
      : {}),
  });
}

export interface BotStateStoreOptions {
  flushDelayMs?: number;
  maxFingerprints?: number;
  onError?: (error: unknown) => void;
}

/** Owns BotState schema, bounded collections, and coalesced async persistence. */
export class BotStateStore {
  private state: BotState;
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private chain: Promise<void> = Promise.resolve();
  private readonly dir: string;
  private readonly options: BotStateStoreOptions;
  private readonly flushDelayMs: number;
  private readonly maxFingerprints: number;

  constructor(dir: string, options: BotStateStoreOptions = {}) {
    this.dir = dir;
    this.options = options;
    this.state = loadState(dir);
    this.flushDelayMs = options.flushDelayMs ?? 25;
    this.maxFingerprints = options.maxFingerprints ?? MAX_PROCESSED_FINGERPRINTS;
    this.state.processed_fingerprints = this.state.processed_fingerprints.slice(-this.maxFingerprints);
    if (this.state.context_tokens) {
      const latest = Object.entries(this.state.context_tokens).sort((a, b) => b[1].updated_at.localeCompare(a[1].updated_at))[0];
      this.state.context_tokens = latest ? { [latest[0]]: latest[1] } : undefined;
    }
  }

  get cursor(): string {
    return this.state.cursor;
  }

  get fingerprints(): readonly string[] {
    return this.state.processed_fingerprints;
  }

  get reminder(): ReminderState | undefined {
    return this.state.reminder;
  }

  getContextToken(ownerUserId: string): ContextTokenRecord | undefined {
    return this.state.context_tokens?.[ownerUserId];
  }

  isProcessed(fingerprint: string): boolean {
    return this.state.processed_fingerprints.includes(fingerprint);
  }

  markReminderSent(updatedAt: string): void {
    this.state.reminder = { reminded_for: updatedAt, awaiting_refresh: true };
    this.touch();
  }

  clearReminder(): void {
    if (!this.state.reminder) return;
    delete this.state.reminder;
    this.touch();
  }

  rememberProcessed(fingerprint: string): void {
    this.state.processed_fingerprints = rememberFingerprint(this.state.processed_fingerprints, fingerprint, this.maxFingerprints);
    this.touch();
  }

  setCommittedCursor(cursor: string): void {
    if (this.state.cursor === cursor) return;
    this.state.cursor = cursor;
    this.touch();
  }

  /** Stores only the current Owner's token, pruning tokens from other users. */
  recordContextToken(ownerUserId: string, contextToken: string, at: Date): void {
    this.state.context_tokens = {
      [ownerUserId]: { context_token: contextToken, updated_at: at.toISOString() },
    };
    this.touch();
  }

  private touch(): void {
    this.dirty = true;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush().catch((error) => this.options.onError?.(error));
    }, this.flushDelayMs);
    this.timer.unref?.();
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    const run = this.chain.then(async () => {
      if (!this.dirty) return;
      this.dirty = false;
      const snapshot: BotState = {
        cursor: this.state.cursor,
        processed_fingerprints: [...this.state.processed_fingerprints],
        ...(this.state.context_tokens ? { context_tokens: { ...this.state.context_tokens } } : {}),
        ...(this.state.reminder ? { reminder: { ...this.state.reminder } } : {}),
      };
      try {
        await writePrivateJsonAsync(this.dir, 'state.json', snapshot);
      } catch (error) {
        this.dirty = true;
        throw error;
      }
    });
    this.chain = run.catch(() => {});
    return run;
  }

  snapshot(): BotState {
    return {
      cursor: this.state.cursor,
      processed_fingerprints: [...this.state.processed_fingerprints],
      ...(this.state.context_tokens ? { context_tokens: { ...this.state.context_tokens } } : {}),
      ...(this.state.reminder ? { reminder: { ...this.state.reminder } } : {}),
    };
  }

  async close(): Promise<void> {
    await this.flush();
  }
}
