import { createHash } from 'node:crypto';
import { existsSync, realpathSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const LEGACY_STATE_FILES = [
  'token.json',
  'config.json',
  'state.json',
  'wechat-ilink.log',
  'wechat-ilink.log.1',
  'lock',
  'control.sock',
];

export function defaultStateRoot(): string {
  return join(homedir(), '.pi', 'agent', 'wechat-ilink');
}

function expandHomePath(value: string): string {
  if (value === '~') return homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2));
  return value;
}

export function projectStateDir(cwd: string, stateRoot: string = defaultStateRoot()): string {
  const absolute = resolve(cwd);
  let canonical = absolute;
  try {
    canonical = realpathSync.native(absolute);
  } catch {
    canonical = absolute;
  }
  const hash = createHash('sha256').update(canonical).digest('hex').slice(0, 12);
  const rawName = basename(canonical);
  const slug = rawName.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[-.]+|[-.]+$/g, '') || 'project';
  return join(stateRoot, 'projects', `${slug}-${hash}`);
}

export function resolveStateDir(cwd: string = process.cwd(), stateRoot: string = defaultStateRoot()): string {
  const override = process.env.WECHAT_ILINK_STATE_DIR?.trim();
  if (override) return resolve(cwd, expandHomePath(override));
  return projectStateDir(cwd, stateRoot);
}

/** Remove legacy flat state files once the project-scoped layout is in use. */
export function cleanupLegacyState(
  stateRoot: string = defaultStateRoot(),
  onWarn?: (message: string) => void,
): string[] {
  const removed: string[] = [];
  for (const name of LEGACY_STATE_FILES) {
    const file = join(stateRoot, name);
    if (!existsSync(file)) continue;
    try {
      rmSync(file, { force: true });
      removed.push(name);
    } catch (error) {
      onWarn?.(`删除旧版状态文件失败：${file}，${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return removed;
}
