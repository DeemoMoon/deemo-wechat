import { readPrivateJson, writePrivateJson } from './private-json.ts';

export interface BotConfig {
  owner_user_id?: string;
  cwd?: string;
}

export function loadConfig(dir: string): BotConfig {
  return readPrivateJson<BotConfig>(dir, 'config.json') ?? {};
}

export function saveConfig(dir: string, config: BotConfig): void {
  writePrivateJson(dir, 'config.json', config);
}
