import { createReadStream, existsSync } from 'node:fs';
import { chmod, mkdir, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { SessionManager } from '@earendil-works/pi-coding-agent';

export interface SessionInfo {
  id: string;
  path: string;
  cwd: string;
  name?: string;
  updatedAt: number;
}

interface CacheEntry {
  mtimeMs: number;
  size: number;
  info?: SessionInfo;
}

const cache = new Map<string, CacheEntry>();
const MAX_SCAN = 1000;

function defaultRoots(): string[] {
  if (process.env.PI_CODING_AGENT_SESSION_DIR) return [process.env.PI_CODING_AGENT_SESSION_DIR];
  const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi', 'agent');
  return [join(agentDir, 'sessions')];
}

async function collectJsonl(dir: string, out: string[] = [], onWarn?: (m: string) => void): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error: any) {
    if (error?.code !== 'ENOENT') onWarn?.(`读取会话目录失败：${dir}，${error?.message ?? error}`);
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await collectJsonl(full, out, onWarn);
    else if (entry.name.endsWith('.jsonl')) out.push(full);
  }
  return out;
}

async function scanSession(
  path: string,
  mtimeMs: number,
  size: number,
  onWarn?: (m: string) => void,
): Promise<SessionInfo | undefined> {
  const cached = cache.get(path);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) return cached.info;

  let header: any;
  let name: string | undefined;
  try {
    const lines = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity });
    let first = true;
    for await (const line of lines) {
      if (first) {
        first = false;
        try {
          header = JSON.parse(line);
        } catch {
          header = undefined;
        }
        if (header?.type !== 'session' || typeof header.id !== 'string') {
          lines.close();
          cache.set(path, { mtimeMs, size, info: undefined });
          return undefined;
        }
        continue;
      }
      if (!line.includes('"session_info"')) continue;
      try {
        const entry = JSON.parse(line);
        if (entry?.type === 'session_info' && typeof entry.name === 'string') name = entry.name;
      } catch {
        // ignore malformed lines
      }
    }
  } catch (error) {
    onWarn?.(`读取会话失败：${path}，${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
  const info: SessionInfo = {
    id: header.id,
    path,
    cwd: typeof header.cwd === 'string' ? header.cwd : '',
    ...(name ? { name } : {}),
    updatedAt: mtimeMs,
  };
  cache.set(path, { mtimeMs, size, info });
  return info;
}

export async function listSessions(
  options: { roots?: string[]; limit?: number; onWarn?: (m: string) => void } = {},
): Promise<SessionInfo[]> {
  const roots = options.roots ?? defaultRoots();
  const paths: string[] = [];
  for (const root of roots) await collectJsonl(root, paths, options.onWarn);
  const stats: Array<{ path: string; mtimeMs: number; size: number }> = [];
  for (const path of paths) {
    try {
      const s = await stat(path);
      stats.push({ path, mtimeMs: s.mtimeMs, size: s.size });
    } catch (error: any) {
      if (error?.code !== 'ENOENT') options.onWarn?.(`stat 会话失败：${path}，${error?.message ?? error}`);
    }
  }
  stats.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const sessions: SessionInfo[] = [];
  for (const { path, mtimeMs, size } of stats.slice(0, MAX_SCAN)) {
    const info = await scanSession(path, mtimeMs, size, options.onWarn);
    if (info) sessions.push(info);
    if (sessions.length >= (options.limit ?? 20)) break;
  }
  return sessions;
}

export type SessionChangeReason = 'new' | 'resume' | 'fork';

export function formatSessionChangePush(reason: SessionChangeReason, label: string, cwd: string): string {
  const action = reason === 'new' ? '已创建并切换到会话' : reason === 'fork' ? '已创建分支会话' : '已切换到会话';
  return `${action}：${label}（工作目录：${cwd}）`;
}

export function formatSessionList(sessions: SessionInfo[], currentPath?: string): string {
  if (sessions.length === 0) return 'No sessions available';
  return sessions
    .map((session, index) => {
      const marker = currentPath && resolve(session.path) === resolve(currentPath) ? ' (current)' : '';
      const name = session.name ? ` ${session.name}` : '';
      return `${index + 1}. ${session.id.slice(0, 8)}${name} · ${session.cwd}${marker}`;
    })
    .join('\n');
}

export async function resolveSession(
  query: string,
  sessions: SessionInfo[],
  onWarn?: (m: string) => void,
): Promise<SessionInfo | undefined> {
  const trimmed = query.trim();
  if (!trimmed) return undefined;
  if (existsSync(trimmed)) {
    try {
      const s = await stat(trimmed);
      if (s.isFile()) return await scanSession(trimmed, s.mtimeMs, s.size, onWarn);
    } catch {
      // fall through
    }
  }
  const byId = sessions.find((s) => s.id === trimmed);
  if (byId) return byId;
  const byPrefix = sessions.filter((s) => s.id.startsWith(trimmed));
  if (byPrefix.length === 1) return byPrefix[0];
  const byName = sessions.filter((s) => s.name === trimmed);
  if (byName.length === 1) return byName[0];
  return undefined;
}

export async function createSessionFile(options: {
  cwd: string;
  name?: string;
  sessionDir?: string;
}): Promise<SessionInfo> {
  const cwd = isAbsolute(options.cwd) ? options.cwd : resolve(options.cwd);
  if (!existsSync(cwd)) throw new Error(`Working directory does not exist or is not a directory: ${cwd}`);
  const cwdStat = await stat(cwd);
  if (!cwdStat.isDirectory()) throw new Error(`Working directory does not exist or is not a directory: ${cwd}`);

  const manager = SessionManager.create(cwd, options.sessionDir ?? process.env.PI_CODING_AGENT_SESSION_DIR);
  const path = manager.newSession();
  if (!path) throw new Error('Could not create session file');
  if (options.name) manager.appendSessionInfo(options.name);
  const header = manager.getHeader();
  const entries = manager.getEntries();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const lines = [header, ...entries].filter(Boolean).map((entry) => JSON.stringify(entry));
  const temp = `${path}.tmp.${randomUUID()}`;
  await writeFile(temp, `${lines.join('\n')}\n`, { mode: 0o600 });
  await chmod(temp, 0o600);
  await rename(temp, path);
  const s = await stat(path);
  cache.delete(path);
  const info = await scanSession(path, s.mtimeMs, s.size);
  if (!info) throw new Error('Could not read new session file');
  return info;
}
