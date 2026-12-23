import { homedir } from 'node:os';
import { join } from 'node:path';
import { readPrivateJson, writePrivateJson } from './private-json.ts';

export interface BotCredentials {
  botToken: string;
  baseUrl: string;
  savedAt: string;
}

export function defaultStateDir(): string {
  return process.env.WECHAT_ILINK_STATE_DIR ?? join(homedir(), '.pi', 'agent', 'wechat-ilink');
}

export function saveCredentials(dir: string, creds: BotCredentials): void {
  writePrivateJson(dir, 'token.json', creds);
}

export function loadCredentials(dir: string): BotCredentials | null {
  return readPrivateJson<BotCredentials>(dir, 'token.json');
}
