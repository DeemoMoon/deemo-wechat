import type { SessionInfo } from './sessions.ts';

/** Holds at most one pending session switch scheduled by a model tool. */
export class SessionBridge {
  private pending?: { token: string; session: SessionInfo; dispatched: boolean };
  private seq = 0;

  schedule(session: SessionInfo): string {
    const token = String((this.seq += 1));
    this.pending = { token, session, dispatched: false };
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

  take(token: string): SessionInfo | undefined {
    if (this.pending?.token !== token) return undefined;
    const session = this.pending.session;
    this.pending = undefined;
    return session;
  }

  clear(): void {
    this.pending = undefined;
  }
}
