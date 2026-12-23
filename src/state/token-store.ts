import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { readPrivateJson, writePrivateJson } from './private-json.ts';

export interface BotCredentials {
  botToken: string;
  baseUrl: string;
  savedAt: string;
}

function defaultStateRoot(): string {
  return join(homedir(), '.pi', 'agent', 'wechat-ilink');
}

export function projectStateDir(cwd: string, root: string = defaultStateRoot()): string {
  const absolute = resolve(cwd);
  let canonical = absolute;
  try {
    canonical = realpathSync.native(absolute);
  } catch {
    canonical = absolute;
  }
  const hash = createHash('sha256').update(canonical).digest('hex').slice(0, 12);
  const rawName = basename(canonical);
  const slug = rawName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'project';
  return join(root, 'projects', `${slug}-${hash}`);
}

export function resolveStateDir(cwd: string = process.cwd(), root: string = defaultStateRoot()): string {
  const override = process.env.WECHAT_ILINK_STATE_DIR?.trim();
  if (override) return override;
  return projectStateDir(cwd, root);
}

export function saveCredentials(dir: string, creds: BotCredentials): void {
  writePrivateJson(dir, 'token.json', creds);
}

export function loadCredentials(dir: string): BotCredentials | null {
  return readPrivateJson<BotCredentials>(dir, 'token.json');
}
