import { getDb } from './idb';

const SETTINGS_PREFIX = 'settings:';

export interface Settings {
  apiKey: string;
  baseUrl: string;
  model: string;
  temperature: number;
  maxTokens: number;
  serviceTokens?: Record<string, string>;
  stateNotes?: Record<string, { value: string; updatedAt: number }>;
}

export const DEFAULT_SETTINGS: Settings = {
  apiKey: '',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  temperature: 0.7,
  maxTokens: 2048,
};

function keyFor(name: keyof Settings): string {
  return `${SETTINGS_PREFIX}${name}`;
}

export async function getSetting<K extends keyof Settings>(
  name: K,
): Promise<Settings[K]> {
  const db = await getDb();
  const raw = await db.get('kv', keyFor(name));
  if (raw === undefined) return DEFAULT_SETTINGS[name];
  return raw as Settings[K];
}

export async function setSetting<K extends keyof Settings>(
  name: K,
  value: Settings[K],
): Promise<void> {
  const db = await getDb();
  await db.put('kv', value, keyFor(name));
}

export async function getSettings(): Promise<Settings> {
  const db = await getDb();
  const result: Settings = { ...DEFAULT_SETTINGS };
  const keys = Object.keys(DEFAULT_SETTINGS) as Array<keyof Settings>;
  for (const k of keys) {
    const raw = await db.get('kv', keyFor(k));
    if (raw !== undefined) {
      Object.assign(result, { [k]: raw });
    }
  }
  const serviceTokens = await db.get('kv', keyFor('serviceTokens'));
  if (serviceTokens !== undefined) {
    result.serviceTokens = serviceTokens as Record<string, string>;
  }
  const stateNotes = await db.get('kv', keyFor('stateNotes'));
  if (stateNotes !== undefined) {
    result.stateNotes = stateNotes as Record<
      string,
      { value: string; updatedAt: number }
    >;
  }
  return result;
}

export async function setSettings(patch: Partial<Settings>): Promise<void> {
  const db = await getDb();
  const entries = Object.entries(patch) as Array<[keyof Settings, unknown]>;
  for (const [k, v] of entries) {
    if (v === undefined) continue;
    await db.put('kv', v, keyFor(k));
  }
}

export async function clearSettings(): Promise<void> {
  const db = await getDb();
  const keys = Object.keys(DEFAULT_SETTINGS) as Array<keyof Settings>;
  for (const k of keys) {
    await db.delete('kv', keyFor(k));
  }
  await db.delete('kv', keyFor('serviceTokens'));
  await db.delete('kv', keyFor('stateNotes'));
}