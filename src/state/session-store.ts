import { join } from 'node:path';

function sessionDirName(ownerUserId: string): string {
  if (/^[A-Za-z0-9_@-]+(?:\.[A-Za-z0-9_@-]+)*$/.test(ownerUserId)) return ownerUserId;
  return encodeURIComponent(ownerUserId).replaceAll('.', '%2E');
}

export function ownerSessionDir(stateDir: string, ownerUserId: string): string {
  return join(stateDir, 'sessions', sessionDirName(ownerUserId));
}
