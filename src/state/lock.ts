import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function lockFile(dir: string): string {
  return join(dir, 'lock');
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function tryCreate(file: string): boolean {
  try {
    writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

export function acquireLock(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = lockFile(dir);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (tryCreate(file)) return;

    const raw = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
    const pid = Number(raw);
    if (pid === process.pid) throw new Error('另一个实例正在运行（当前进程已持有锁）');
    if (Number.isInteger(pid) && pid > 0 && isAlive(pid)) throw new Error(`另一个实例正在运行（pid ${pid}）`);

    // Stale lock: rename it out of the way atomically, then retry the exclusive create.
    const stale = `${file}.stale.${process.pid}.${Date.now()}`;
    try {
      renameSync(file, stale);
      rmSync(stale, { force: true });
    } catch {
      // Another process reclaimed or created the lock first; the next try decides.
    }
  }
  throw new Error('另一个实例正在运行');
}

export function releaseLock(dir: string): void {
  const file = lockFile(dir);
  if (!existsSync(file)) return;
  if (Number(readFileSync(file, 'utf8').trim()) !== process.pid) return;
  rmSync(file, { force: true });
}
