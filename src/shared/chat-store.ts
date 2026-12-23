import { getDb } from './idb';
import type { ChatRecord } from './types';

function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `chat-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function listChats(): Promise<ChatRecord[]> {
  const db = await getDb();
  const all = await db.getAll('chats');
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getChat(id: string): Promise<ChatRecord | null> {
  const db = await getDb();
  const rec = await db.get('chats', id);
  return rec ?? null;
}

export async function saveChat(record: ChatRecord): Promise<void> {
  const db = await getDb();
  const next: ChatRecord = { ...record, updatedAt: Date.now() };
  await db.put('chats', next);
}

export async function deleteChat(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('chats', id);
}

export async function createChat(): Promise<ChatRecord> {
  const now = Date.now();
  const record: ChatRecord = {
    id: newId(),
    title: 'New chat',
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
  await saveChat(record);
  return record;
}