import type { SessionInfo } from './sessions.ts';

export type SessionBridgeAction = 'create' | 'switch';

export interface SessionBridgeEntry {
  session: SessionInfo;
  action: SessionBridgeAction;
  notifyWechat: boolean;
}

/** Holds at most one pending session switch scheduled by a model tool. */
export class SessionBridge {
  private pending?: (SessionBridgeEntry & { token: string; dispatched: boolean });
  private seq = 0;

  schedule(
    session: SessionInfo,
    options: { action?: SessionBridgeAction; notifyWechat?: boolean } = {},
  ): string {
    const token = String((this.seq += 1));
    this.pending = {
      token,
      session,
      action: options.action ?? 'switch',
      notifyWechat: options.notifyWechat ?? false,
      dispatched: false,
    };
    return token;
  }

  /** Token to dispatch as a command, at most once per scheduled switch. */
  get nextDispatchToken(): string | undefined {
    if (!this.pending || this.pending.dispatched) return undefined;
    return this.pending.token;
  }

  markDispatched(token: string): void {
    if (this.pending?.token === token) this.pending.dispatched = true;
  }

  /** Consume the pending entry, including the action that scheduled it. */
  takeEntry(token: string): SessionBridgeEntry | undefined {
    if (this.pending?.token !== token) return undefined;
    const { session, action, notifyWechat } = this.pending;
    this.pending = undefined;
    return { session, action, notifyWechat };
  }

  take(token: string): SessionInfo | undefined {
    return this.takeEntry(token)?.session;
  }

  clear(): void {
    this.pending = undefined;
  }
}
