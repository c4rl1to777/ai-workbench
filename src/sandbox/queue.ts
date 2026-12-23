import { getDb } from '../shared/idb';
import { getBus } from '../shared/bus';
import type { SandboxId, TaskId, TaskRecord, TaskStatus } from '../shared/types';

function publishTaskUpdated(task: TaskRecord): void {
  try {
    getBus().publish({ type: 'task:updated', task });
  } catch {
    // bus unavailable (e.g. non-browser test env) — ignore
  }
}

function uuid(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') {
    return c.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'));
  return (
    hex.slice(0, 4).join('') +
    '-' +
    hex.slice(4, 6).join('') +
    '-' +
    hex.slice(6, 8).join('') +
    '-' +
    hex.slice(8, 10).join('') +
    '-' +
    hex.slice(10, 16).join('')
  );
}

export interface ListFilter {
  status?: TaskStatus | TaskStatus[];
  sandboxId?: SandboxId;
  claimedBy?: string;
  limit?: number;
}

export async function enqueue(
  sandboxId: SandboxId,
  params?: Record<string, unknown>,
  prompt?: string,
): Promise<TaskRecord> {
  const db = await getDb();
  const now = Date.now();
  const record: TaskRecord = {
    id: uuid(),
    sandboxId,
    status: 'pending',
    prompt: prompt ?? '',
    params,
    createdAt: now,
    updatedAt: now,
  };
  await db.put('tasks', record);
  publishTaskUpdated(record);
  return record;
}

export async function get(id: TaskId): Promise<TaskRecord | null> {
  const db = await getDb();
  const found = await db.get('tasks', id);
  return found ?? null;
}

export async function list(filter: ListFilter = {}): Promise<TaskRecord[]> {
  const db = await getDb();
  const all = await db.getAll('tasks');
  const statuses = filter.status
    ? Array.isArray(filter.status)
      ? filter.status
      : [filter.status]
    : null;
  let out = all.filter((t) => {
    if (statuses && !statuses.includes(t.status)) return false;
    if (filter.sandboxId !== undefined && t.sandboxId !== filter.sandboxId) {
      return false;
    }
    if (filter.claimedBy !== undefined && t.claimedBy !== filter.claimedBy) {
      return false;
    }
    return true;
  });
  out.sort((a, b) => a.createdAt - b.createdAt);
  if (filter.limit !== undefined && filter.limit >= 0) {
    out = out.slice(0, filter.limit);
  }
  return out;
}

export async function claimNext(workerId: string): Promise<TaskRecord | null> {
  const db = await getDb();
  const tx = db.transaction('tasks', 'readwrite');
  const store = tx.objectStore('tasks');
  const pending = await store.index('by-status').getAll('pending');
  if (pending.length === 0) {
    await tx.done;
    return null;
  }
  pending.sort((a, b) => a.createdAt - b.createdAt);
  const next = pending[0];
  const now = Date.now();
  const claimed: TaskRecord = {
    ...next,
    status: 'claimed',
    claimedBy: workerId,
    claimedAt: now,
    updatedAt: now,
  };
  await store.put(claimed);
  await tx.done;
  publishTaskUpdated(claimed);
  return claimed;
}

export async function claimById(
  taskId: TaskId,
  workerId: string,
): Promise<TaskRecord | null> {
  const db = await getDb();
  const tx = db.transaction('tasks', 'readwrite');
  const store = tx.objectStore('tasks');
  const existing = await store.get(taskId);
  if (!existing || existing.status !== 'pending') {
    await tx.done;
    return null;
  }
  const now = Date.now();
  const claimed: TaskRecord = {
    ...existing,
    status: 'claimed',
    claimedBy: workerId,
    claimedAt: now,
    updatedAt: now,
  };
  await store.put(claimed);
  await tx.done;
  publishTaskUpdated(claimed);
  return claimed;
}

export async function start(id: TaskId, workerId: string): Promise<TaskRecord> {
  const db = await getDb();
  const tx = db.transaction('tasks', 'readwrite');
  const store = tx.objectStore('tasks');
  const existing = await store.get(id);
  if (!existing) {
    await tx.done;
    throw new Error(`task not found: ${id}`);
  }
  if (existing.status !== 'claimed') {
    await tx.done;
    throw new Error(`task ${id} is ${existing.status}, expected claimed`);
  }
  if (existing.claimedBy !== workerId) {
    await tx.done;
    throw new Error(`task ${id} claimed by ${existing.claimedBy}, not ${workerId}`);
  }
  const now = Date.now();
  const updated: TaskRecord = {
    ...existing,
    status: 'running',
    updatedAt: now,
  };
  await store.put(updated);
  await tx.done;
  publishTaskUpdated(updated);
  return updated;
}

export async function heartbeat(id: TaskId): Promise<TaskRecord> {
  const db = await getDb();
  const tx = db.transaction('tasks', 'readwrite');
  const store = tx.objectStore('tasks');
  const existing = await store.get(id);
  if (!existing) {
    await tx.done;
    throw new Error(`task not found: ${id}`);
  }
  const updated: TaskRecord = { ...existing, updatedAt: Date.now() };
  await store.put(updated);
  await tx.done;
  publishTaskUpdated(updated);
  return updated;
}

export async function finish(id: TaskId, result: string): Promise<TaskRecord> {
  const db = await getDb();
  const tx = db.transaction('tasks', 'readwrite');
  const store = tx.objectStore('tasks');
  const existing = await store.get(id);
  if (!existing) {
    await tx.done;
    throw new Error(`task not found: ${id}`);
  }
  if (existing.status !== 'running') {
    await tx.done;
    throw new Error(`task ${id} is ${existing.status}, expected running`);
  }
  const now = Date.now();
  const updated: TaskRecord = {
    ...existing,
    status: 'done',
    result,
    updatedAt: now,
  };
  await store.put(updated);
  await tx.done;
  publishTaskUpdated(updated);
  return updated;
}

export async function fail(id: TaskId, error: string): Promise<TaskRecord> {
  const db = await getDb();
  const tx = db.transaction('tasks', 'readwrite');
  const store = tx.objectStore('tasks');
  const existing = await store.get(id);
  if (!existing) {
    await tx.done;
    throw new Error(`task not found: ${id}`);
  }
  if (existing.status !== 'running') {
    await tx.done;
    throw new Error(`task ${id} is ${existing.status}, expected running`);
  }
  const now = Date.now();
  const updated: TaskRecord = {
    ...existing,
    status: 'failed',
    error,
    updatedAt: now,
  };
  await store.put(updated);
  await tx.done;
  publishTaskUpdated(updated);
  return updated;
}

export async function cancel(id: TaskId): Promise<TaskRecord> {
  const db = await getDb();
  const tx = db.transaction('tasks', 'readwrite');
  const store = tx.objectStore('tasks');
  const existing = await store.get(id);
  if (!existing) {
    await tx.done;
    throw new Error(`task not found: ${id}`);
  }
  const now = Date.now();
  const updated: TaskRecord = {
    ...existing,
    status: 'cancelled',
    updatedAt: now,
  };
  await store.put(updated);
  await tx.done;
  publishTaskUpdated(updated);
  return updated;
}

export async function retry(id: TaskId): Promise<TaskRecord> {
  const db = await getDb();
  const tx = db.transaction('tasks', 'readwrite');
  const store = tx.objectStore('tasks');
  const existing = await store.get(id);
  if (!existing) {
    await tx.done;
    throw new Error(`task not found: ${id}`);
  }
  if (existing.status !== 'failed' && existing.status !== 'interrupted') {
    await tx.done;
    throw new Error(`task ${id} is ${existing.status}, expected failed or interrupted`);
  }
  const now = Date.now();
  const updated: TaskRecord = {
    ...existing,
    status: 'pending',
    claimedBy: undefined,
    claimedAt: undefined,
    error: undefined,
    updatedAt: now,
  };
  await store.put(updated);
  await tx.done;
  publishTaskUpdated(updated);
  return updated;
}

export async function setCheckpoint(
  taskId: TaskId,
  data: unknown,
): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('tasks', 'readwrite');
  const store = tx.objectStore('tasks');
  const existing = await store.get(taskId);
  if (!existing) {
    await tx.done;
    return;
  }
  const updated: TaskRecord = {
    ...existing,
    checkpoint: data,
    updatedAt: Date.now(),
  };
  await store.put(updated);
  await tx.done;
  publishTaskUpdated(updated);
}

const TERMINAL_STATUSES: TaskStatus[] = [
  'done',
  'failed',
  'cancelled',
  'interrupted',
];

function isTerminal(status: TaskStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

export async function deleteTask(
  id: TaskId,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = await getDb();
  const tx = db.transaction('tasks', 'readwrite');
  const store = tx.objectStore('tasks');
  const existing = await store.get(id);
  if (!existing) {
    await tx.done;
    return { ok: false, error: `task not found: ${id}` };
  }
  if (!isTerminal(existing.status)) {
    await tx.done;
    return { ok: false, error: 'task is still active — cancel it first' };
  }
  await store.delete(id);
  await tx.done;
  return { ok: true };
}

export async function deleteTerminal(): Promise<{ ok: true; removed: number }> {
  const db = await getDb();
  const tx = db.transaction('tasks', 'readwrite');
  const store = tx.objectStore('tasks');
  const all = await store.getAll();
  let removed = 0;
  for (const task of all) {
    if (isTerminal(task.status)) {
      await store.delete(task.id);
      removed++;
    }
  }
  await tx.done;
  return { ok: true, removed };
}

export async function listStale(thresholdMs: number): Promise<TaskRecord[]> {
  const db = await getDb();
  const running = await db.getAllFromIndex('tasks', 'by-status', 'running');
  const cutoff = Date.now() - thresholdMs;
  return running
    .filter((t) => t.updatedAt < cutoff)
    .sort((a, b) => a.updatedAt - b.updatedAt);
}

export async function markAllRunningInterrupted(): Promise<number> {
  const db = await getDb();
  const tx = db.transaction('tasks', 'readwrite');
  const store = tx.objectStore('tasks');
  const all = await store.getAll();
  const now = Date.now();
  let count = 0;
  const interrupted: TaskRecord[] = [];
  for (const task of all) {
    if (task.status === 'running') {
      const next: TaskRecord = { ...task, status: 'interrupted', updatedAt: now };
      await store.put(next);
      interrupted.push(next);
      count++;
    }
  }
  await tx.done;
  for (const t of interrupted) publishTaskUpdated(t);
  return count;
}

export const queue = {
  enqueue,
  get,
  list,
  claimNext,
  claimById,
  start,
  heartbeat,
  finish,
  fail,
  cancel,
  retry,
  setCheckpoint,
  listStale,
  markAllRunningInterrupted,
  delete: deleteTask,
  deleteTerminal,
};
