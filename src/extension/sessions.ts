import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';

export interface SessionInfo {
  id: string;
  path: string;
  cwd: string;
  name?: string;
  updatedAt: number;
}

function defaultRoots(): string[] {
  if (process.env.PI_CODING_AGENT_SESSION_DIR) return [process.env.PI_CODING_AGENT_SESSION_DIR];
  const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi', 'agent');
  return [join(agentDir, 'sessions')];
}

function walkJsonl(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    let stats;
    try {
      stats = statSync(full);
    } catch {
      continue;
    }
    if (stats.isDirectory()) walkJsonl(full, out);
    else if (name.endsWith('.jsonl')) out.push(full);
  }
  return out;
}

function readSessionInfo(path: string): SessionInfo | undefined {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
  const lines = raw.split('\n').filter(Boolean);
  let header: any;
  try {
    header = JSON.parse(lines[0] ?? '');
  } catch {
    return undefined;
  }
  if (header?.type !== 'session' || typeof header.id !== 'string') return undefined;

  let name: string | undefined;
  for (const line of lines) {
    try {
      const entry = JSON.parse(line);
      if (entry?.type === 'session_info' && typeof entry.name === 'string') name = entry.name;
    } catch {
      // ignore malformed lines
    }
  }
  let updatedAt = 0;
  try {
    updatedAt = statSync(path).mtimeMs;
  } catch {
    // ignore
  }
  return {
    id: header.id,
    path,
    cwd: typeof header.cwd === 'string' ? header.cwd : '',
    ...(name ? { name } : {}),
    updatedAt,
  };
}

export function listSessions(options: { roots?: string[]; limit?: number } = {}): SessionInfo[] {
  const roots = options.roots ?? defaultRoots();
  const sessions: SessionInfo[] = [];
  for (const root of roots) {
    for (const path of walkJsonl(root)) {
      const info = readSessionInfo(path);
      if (info) sessions.push(info);
    }
  }
  sessions.sort((a, b) => b.updatedAt - a.updatedAt);
  return sessions.slice(0, options.limit ?? 20);
}

export function formatSessionList(sessions: SessionInfo[], currentPath?: string): string {
  if (sessions.length === 0) return '没有可用会话';
  return sessions
    .map((session, index) => {
      const marker = currentPath && resolve(session.path) === resolve(currentPath) ? '（当前）' : '';
      const name = session.name ? ` ${session.name}` : '';
      return `${index + 1}. ${session.id.slice(0, 8)}${name} · ${session.cwd}${marker}`;
    })
    .join('\n');
}

export function resolveSession(query: string, sessions: SessionInfo[]): SessionInfo | undefined {
  const trimmed = query.trim();
  if (!trimmed) return undefined;
  if (existsSync(trimmed) && statSync(trimmed).isFile()) {
    const info = readSessionInfo(trimmed);
    if (info) return info;
  }
  const byId = sessions.find((s) => s.id === trimmed);
  if (byId) return byId;
  const byPrefix = sessions.filter((s) => s.id.startsWith(trimmed));
  if (byPrefix.length === 1) return byPrefix[0];
  const byName = sessions.filter((s) => s.name === trimmed);
  if (byName.length === 1) return byName[0];
  return undefined;
}

export function createSessionFile(options: { cwd: string; name?: string; sessionDir?: string }): SessionInfo {
  const cwd = isAbsolute(options.cwd) ? options.cwd : resolve(options.cwd);
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
    throw new Error(`工作目录不存在或不是目录：${cwd}`);
  }
  const manager = SessionManager.create(cwd, options.sessionDir ?? process.env.PI_CODING_AGENT_SESSION_DIR);
  const path = manager.newSession();
  if (!path) throw new Error('无法创建会话文件');
  if (options.name) manager.appendSessionInfo(options.name);
  const header = manager.getHeader();
  const entries = manager.getEntries();
  mkdirSync(dirname(path), { recursive: true });
  const lines = [header, ...entries].filter(Boolean).map((entry) => JSON.stringify(entry));
  writeFileSync(path, `${lines.join('\n')}\n`);
  const info = readSessionInfo(path);
  if (!info) throw new Error('新会话文件无法读取');
  return info;
}

export function sessionBasename(path: string): string {
  return basename(path);
}
