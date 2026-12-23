import { appendFile, chmod, mkdir, rename, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { resolveStateDir } from './state/state-dir.ts';

export const MAX_LOG_BYTES = 1_000_000;
const FLUSH_DELAY_MS = 50;

export function logFileForStateDir(stateDir: string): string {
  return process.env.WECHAT_ILINK_LOG_FILE ?? join(stateDir, 'wechat-ilink.log');
}

export function defaultLogFile(cwd: string = process.cwd()): string {
  return logFileForStateDir(resolveStateDir(cwd));
}

export interface FileLogger {
  (message: string): void;
  path: string;
  flush(): Promise<void>;
}

export function createFileLogger(file: string = defaultLogFile(), maxBytes: number = MAX_LOG_BYTES): FileLogger {
  const dir = dirname(file);
  let buffer: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let chain: Promise<void> = Promise.resolve();
  let prepared = false;

  const writeBatch = async (lines: string[]): Promise<void> => {
    if (lines.length === 0) return;
    if (!prepared) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      prepared = true;
    }
    try {
      const info = await stat(file).catch(() => undefined);
      if (info && info.size >= maxBytes) {
        await rename(file, `${file}.1`).catch(() => {});
      }
    } catch {
      // rotation is best-effort; logging must never take the process down
    }
    try {
      await appendFile(file, lines.join(''), { mode: 0o600 });
      await chmod(file, 0o600).catch(() => {});
    } catch {
      // logging must never take the process down
    }
  };

  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, FLUSH_DELAY_MS);
    timer.unref?.();
  };

  const flush = (): Promise<void> => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (buffer.length > 0) {
      const lines = buffer;
      buffer = [];
      const run = chain.then(() => writeBatch(lines));
      chain = run.catch(() => {});
      return run;
    }
    return chain;
  };

  const logger = ((message: string) => {
    buffer.push(`${new Date().toISOString()} ${message}\n`);
    if (buffer.length >= 100) void flush();
    else schedule();
  }) as FileLogger;
  logger.path = file;
  logger.flush = flush;
  return logger;
}
