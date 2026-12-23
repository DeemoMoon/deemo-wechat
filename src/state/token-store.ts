import { readPrivateJson, writePrivateJson } from './private-json.ts';

export interface BotCredentials {
  botToken: string;
  baseUrl: string;
  savedAt: string;
}

export function saveCredentials(dir: string, creds: BotCredentials): void {
  writePrivateJson(dir, 'token.json', creds);
}

export function loadCredentials(dir: string): BotCredentials | null {
  return readPrivateJson<BotCredentials>(dir, 'token.json');
}
