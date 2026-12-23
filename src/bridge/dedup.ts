import { createHash } from 'node:crypto';
import type { InboundMessage } from '../ilink/client.ts';

export const MAX_PROCESSED_FINGERPRINTS = 200;

export function messageFingerprint(message: InboundMessage, position?: string): string {
  if (message.messageId) return `id:${message.messageId}`;
  const contentHash = createHash('sha256').update(JSON.stringify(message.items)).digest('hex');
  if (!message.timestamp && position !== undefined) {
    return createHash('sha256')
      .update(`${message.fromUserId}\0\0${contentHash}\0${position}`)
      .digest('hex');
  }
  return createHash('sha256')
    .update(`${message.fromUserId}\0${message.timestamp ?? ''}\0${contentHash}`)
    .digest('hex');
}

export function rememberFingerprint(
  fingerprints: readonly string[],
  fingerprint: string,
  max = MAX_PROCESSED_FINGERPRINTS,
): string[] {
  const next = fingerprints.filter((item) => item !== fingerprint);
  next.push(fingerprint);
  if (next.length <= max) return next;
  return max > 0 ? next.slice(next.length - max) : [];
}
