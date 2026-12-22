import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface BotCredentials {
  botToken: string;
  baseUrl: string;
  savedAt: string;
}

export function defaultStateDir(): string {
  return process.env.WECHAT_ILINK_STATE_DIR ?? join(homedir(), '.pi', 'agent', 'wechat-ilink');
}

export function saveCredentials(dir: string, creds: BotCredentials): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const file = join(dir, 'token.json');
  writeFileSync(file, `${JSON.stringify(creds, null, 2)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function loadCredentials(dir: string): BotCredentials | null {
  const file = join(dir, 'token.json');
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8')) as BotCredentials;
}
