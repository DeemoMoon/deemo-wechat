import { readPrivateJson, writePrivateJson } from './private-json.ts';

export interface ContextTokenRecord {
  context_token: string;
  updated_at: string;
}

export interface BotState {
  cursor: string;
  processed_fingerprints: string[];
  context_tokens?: Record<string, ContextTokenRecord>;
}

function loadContextTokens(raw: unknown): Record<string, ContextTokenRecord> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const tokens: Record<string, ContextTokenRecord> = {};
  for (const [ownerUserId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const record = value as Partial<ContextTokenRecord>;
    if (typeof record.context_token !== 'string' || typeof record.updated_at !== 'string') continue;
    tokens[ownerUserId] = { context_token: record.context_token, updated_at: record.updated_at };
  }
  return Object.keys(tokens).length > 0 ? tokens : undefined;
}

export function loadState(dir: string): BotState {
  const stored = readPrivateJson<Partial<BotState>>(dir, 'state.json');
  if (!stored) return { cursor: '', processed_fingerprints: [] };
  const contextTokens = loadContextTokens(stored.context_tokens);
  return {
    cursor: typeof stored.cursor === 'string' ? stored.cursor : '',
    processed_fingerprints: Array.isArray(stored.processed_fingerprints)
      ? stored.processed_fingerprints.filter((value): value is string => typeof value === 'string')
      : [],
    ...(contextTokens ? { context_tokens: contextTokens } : {}),
  };
}

export function saveState(dir: string, state: BotState): void {
  writePrivateJson(dir, 'state.json', {
    cursor: state.cursor,
    processed_fingerprints: state.processed_fingerprints,
    ...(state.context_tokens && Object.keys(state.context_tokens).length > 0
      ? { context_tokens: state.context_tokens }
      : {}),
  });
}

export function withContextToken(
  state: BotState,
  ownerUserId: string,
  contextToken: string,
  at: Date = new Date(),
): BotState {
  return {
    ...state,
    context_tokens: {
      ...(state.context_tokens ?? {}),
      [ownerUserId]: { context_token: contextToken, updated_at: at.toISOString() },
    },
  };
}
