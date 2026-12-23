import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defaultStateDir } from './state/token-store.ts';

export const MAX_LOG_BYTES = 1_000_000;

export function defaultLogFile(): string {
  return process.env.WECHAT_ILINK_LOG_FILE ?? join(defaultStateDir(), 'wechat-ilink.log');
}

export interface FileLogger {
  (message: string): void;
  path: string;
}

export function createFileLogger(file: string = defaultLogFile(), maxBytes: number = MAX_LOG_BYTES): FileLogger {
  const dir = dirname(file);
  const logger = ((message: string) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      if (existsSync(file) && statSync(file).size >= maxBytes) {
        renameSync(file, `${file}.1`);
      }
    } catch {
      // rotation is best-effort; logging must never take the process down
    }
    try {
      appendFileSync(file, `${new Date().toISOString()} ${message}\n`, { mode: 0o600 });
      chmodSync(file, 0o600);
    } catch {
      // logging must never take the process down
    }
  }) as FileLogger;
  logger.path = file;
  return logger;
}

export function readLogTail(file: string, lines = 100): string {
  if (!existsSync(file)) return '';
  const content = readFileSync(file, 'utf8').trimEnd();
  if (!content) return '';
  return content.split('\n').slice(-lines).join('\n');
}
