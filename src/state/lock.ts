import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

export function acquireLock(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = lockFile(dir);
  if (existsSync(file)) {
    const pid = Number(readFileSync(file, 'utf8').trim());
    if (pid === process.pid) throw new Error('另一个实例正在运行（当前进程已持有锁）');
    if (Number.isInteger(pid) && pid > 0 && isAlive(pid)) throw new Error(`另一个实例正在运行（pid ${pid}）`);
    rmSync(file, { force: true });
  }
  try {
    writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('另一个实例正在运行');
    throw error;
  }
}

export function releaseLock(dir: string): void {
  const file = lockFile(dir);
  if (!existsSync(file)) return;
  if (Number(readFileSync(file, 'utf8').trim()) !== process.pid) return;
  rmSync(file, { force: true });
}
