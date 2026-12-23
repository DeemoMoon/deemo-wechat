import type { SessionInfo } from './sessions.ts';

/** Holds at most one pending session switch scheduled by a model tool. */
export class SessionBridge {
  private pending?: { token: string; session: SessionInfo };
  private seq = 0;

  schedule(session: SessionInfo): string {
    const token = String((this.seq += 1));
    this.pending = { token, session };
    return token;
  }

  get pendingToken(): string | undefined {
    return this.pending?.token;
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
