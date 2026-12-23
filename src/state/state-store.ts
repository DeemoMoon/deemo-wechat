import { readPrivateJson, writePrivateJson } from './private-json.ts';

export interface BotState {
  cursor: string;
  processed_fingerprints: string[];
}

export function loadState(dir: string): BotState {
  const stored = readPrivateJson<Partial<BotState>>(dir, 'state.json');
  if (!stored) return { cursor: '', processed_fingerprints: [] };
  return {
    cursor: typeof stored.cursor === 'string' ? stored.cursor : '',
    processed_fingerprints: Array.isArray(stored.processed_fingerprints)
      ? stored.processed_fingerprints.filter((value): value is string => typeof value === 'string')
      : [],
  };
}

export function saveState(dir: string, state: BotState): void {
  writePrivateJson(dir, 'state.json', {
    cursor: state.cursor,
    processed_fingerprints: state.processed_fingerprints,
  });
}
