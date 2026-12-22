import * as Comlink from 'comlink';
import { queue } from '../sandbox/queue';
import { registry } from '../sandbox/registry';
import type { Permission, SandboxManifest } from '../sandbox/manifest';
import type { TaskRecord } from '../shared/types';

export interface RunResult {
  ok: boolean;
  error?: string;
}

export interface ExecutorApi {
  ping(): Promise<{ pongAt: number }>;
  run(taskId: string): Promise<RunResult>;
}

const WORKER_ID = `executor-${Math.random().toString(36).slice(2, 10)}`;
const HEARTBEAT_MS = 5000;

function hasPerm(manifest: SandboxManifest, perm: Permission): boolean {
  return manifest.permissions.includes(perm);
}

function permissionDenied(cap: string): Error {
  return new Error(`permission denied: ${cap}`);
}

async function getOpfsRoot(): Promise<FileSystemDirectoryHandle> {
  const nav = navigator as Navigator & {
    storage?: { getDirectory?: () => Promise<FileSystemDirectoryHandle> };
  };
  if (!nav.storage || typeof nav.storage.getDirectory !== 'function') {
    throw new Error('OPFS unavailable');
  }
  return nav.storage.getDirectory();
}

async function opfsRead(path: string): Promise<string> {
  const root = await getOpfsRoot();
  const parts = path.split('/').filter(Boolean);
  const name = parts.pop();
  if (!name) throw new Error(`invalid path: ${path}`);
  let dir = root;
  for (const part of parts) {
    dir = await dir.getDirectoryHandle(part);
  }
  const file = await dir.getFileHandle(name);
  const blob = await file.getFile();
  return await blob.text();
}

async function opfsReadBinary(path: string): Promise<Uint8Array> {
  const root = await getOpfsRoot();
  const parts = path.split('/').filter(Boolean);
  const name = parts.pop();
  if (!name) throw new Error(`invalid path: ${path}`);
  let dir = root;
  for (const part of parts) {
    dir = await dir.getDirectoryHandle(part);
  }
  const file = await dir.getFileHandle(name);
  const blob = await file.getFile();
  return new Uint8Array(await blob.arrayBuffer());
}

async function opfsWrite(path: string, data: string | Uint8Array): Promise<void> {
  const root = await getOpfsRoot();
  const parts = path.split('/').filter(Boolean);
  const name = parts.pop();
  if (!name) throw new Error(`invalid path: ${path}`);
  let dir = root;
  for (const part of parts) {
    dir = await dir.getDirectoryHandle(part, { create: true });
  }
  const file = await dir.getFileHandle(name, { create: true });
  const writable = await file.createWritable();
  await writable.write(data as unknown as FileSystemWriteChunkType);
  await writable.close();
}

async function patchTask(
  taskId: string,
  patch: Partial<TaskRecord>,
): Promise<void> {
  const { getDb } = await import('../shared/idb');
  const db = await getDb();
  const tx = db.transaction('tasks', 'readwrite');
  const store = tx.objectStore('tasks');
  const existing = await store.get(taskId);
  if (existing) {
    await store.put({ ...existing, ...patch, updatedAt: Date.now() });
  }
  await tx.done;
}

interface SandboxContext {
  fs: {
    read(path: string): Promise<string>;
    readBinary(path: string): Promise<Uint8Array>;
    write(path: string, data: string | Uint8Array): Promise<void>;
    list(path: string): Promise<Array<{ name: string; path: string; size: number }>>;
  };
  fetch(url: string, opts?: RequestInit): Promise<Response>;
  progress(pct: number): Promise<void>;
  log(line: string): Promise<void>;
  checkpoint(data: unknown): Promise<void>;
  params: Record<string, unknown>;
  resumeData: unknown;
  audio: {
    decode(bytes: Uint8Array, opts?: { sampleRate?: number }): Promise<{
      samples: Float32Array;
      sampleRate: number;
      durationSec: number;
    }>;
  };
}

function buildContext(
  manifest: SandboxManifest,
  task: TaskRecord,
): SandboxContext {
  const canRead = hasPerm(manifest, 'opfs:read');
  const canWrite = hasPerm(manifest, 'opfs:write');
  const canFetch =
    hasPerm(manifest, 'net:fetch') || hasPerm(manifest, 'net:transcribe');

  return {
    fs: {
      async read(path: string): Promise<string> {
        if (!canRead) throw permissionDenied('fs.read');
        return opfsRead(path);
      },
      async readBinary(path: string): Promise<Uint8Array> {
        if (!canRead) throw permissionDenied('opfs:read');
        return opfsReadBinary(path);
      },
      async write(path: string, data: string | Uint8Array): Promise<void> {
        if (!canWrite) throw permissionDenied('fs.write');
        return opfsWrite(path, data);
      },
      async list(
        path: string,
      ): Promise<Array<{ name: string; path: string; size: number }>> {
        if (!canRead) throw permissionDenied('fs.list');
        const root = await getOpfsRoot();
        const parts = path.split('/').filter(Boolean);
        let dir = root;
        for (const part of parts) {
          dir = await dir.getDirectoryHandle(part);
        }
        const out: Array<{ name: string; path: string; size: number }> = [];
        for await (const [name, handle] of dir.entries()) {
          if (handle.kind === 'file') {
            const file = await (handle as FileSystemFileHandle).getFile();
            const full = parts.length ? `${parts.join('/')}/${name}` : name;
            out.push({ name, path: full, size: file.size });
          }
        }
        out.sort((a, b) => a.path.localeCompare(b.path));
        return out;
      },
    },
    async fetch(url: string, opts?: RequestInit): Promise<Response> {
      if (!canFetch) throw permissionDenied('net:fetch');
      return globalThis.fetch(url, opts);
    },
    async progress(pct: number): Promise<void> {
      await patchTask(task.id, { progress: pct });
    },
    async log(line: string): Promise<void> {
      const current = await queue.get(task.id);
      const prev = (current as unknown as { logs?: string[] } | null)?.logs ?? [];
      await patchTask(task.id, {
        logs: [...prev, line],
      } as unknown as Partial<TaskRecord>);
    },
    async checkpoint(data: unknown): Promise<void> {
      await queue.setCheckpoint(task.id, data);
    },
    params: task.params ?? {},
    resumeData: task.checkpoint ?? null,
    audio: {
      async decode(bytes: Uint8Array, opts?: { sampleRate?: number }) {
        const channel = new BroadcastChannel('aiwb:audio');
        const requestId = (globalThis.crypto as Crypto).randomUUID();
        return await new Promise<{
          samples: Float32Array;
          sampleRate: number;
          durationSec: number;
        }>((resolve, reject) => {
          let settled = false;
          const finish = (fn: () => void) => {
            if (settled) return;
            settled = true;
            channel.removeEventListener('message', onMsg);
            channel.close();
            fn();
          };
          const onMsg = (ev: MessageEvent) => {
            const d = ev.data;
            if (!d || d.requestId !== requestId) return;
            if (d.type === 'audio:decode:result') {
              // structured clone should give Float32Array, but be defensive
              const samples = d.samples instanceof Float32Array
                ? d.samples
                : new Float32Array(d.samples);
              finish(() => resolve({
                samples,
                sampleRate: d.sampleRate,
                durationSec: d.durationSec,
              }));
            } else if (d.type === 'audio:decode:error') {
              finish(() => reject(new Error(d.error || 'audio decode failed')));
            }
          };
          channel.addEventListener('message', onMsg);
          channel.postMessage({
            type: 'audio:decode',
            requestId,
            bytes,
            opts: opts || {},
          });
          setTimeout(() => {
            finish(() => reject(new Error('audio decode timed out (30s)')));
          }, 30000);
        });
      },
    },
  };
}

async function loadEntry(
  source: string,
  entryName: string,
): Promise<(ctx: SandboxContext, params: Record<string, unknown>) => unknown> {
  const blob = new Blob([source], { type: 'text/javascript' });
  const url = URL.createObjectURL(blob);
  try {
    const mod = (await import(/* @vite-ignore */ url)) as Record<string, unknown>;
    const fn = mod[entryName] ?? mod.default;
    if (typeof fn !== 'function') {
      throw new Error(`entry '${entryName}' not found in sandbox script`);
    }
    return fn as (ctx: SandboxContext, params: Record<string, unknown>) => unknown;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function runTask(taskId: string): Promise<RunResult> {
  let task = await queue.get(taskId);
  if (!task) {
    return { ok: false, error: `task not found: ${taskId}` };
  }

  // Design decision: run() accepts a task that is either 'pending' or 'claimed'.
  // - pending  → claim this exact task via claimById()
  // - claimed  → must be claimed by this worker; otherwise fail fast
  // - anything else → fail fast
  if (task.status === 'pending') {
    const claimed = await queue.claimById(taskId, WORKER_ID);
    if (!claimed) {
      return {
        ok: false,
        error: `task not pending: ${taskId}`,
      };
    }
    task = claimed;
  } else if (task.status === 'claimed') {
    if (task.claimedBy !== WORKER_ID) {
      return {
        ok: false,
        error: `task claimed by ${task.claimedBy ?? 'unknown'}`,
      };
    }
  } else {
    return {
      ok: false,
      error: `task ${taskId} is ${task.status}, expected pending or claimed`,
    };
  }

  try {
    await queue.start(taskId, WORKER_ID);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }

  const heartbeat = setInterval(() => {
    queue.heartbeat(taskId).catch(() => {
      /* ignore heartbeat errors */
    });
  }, HEARTBEAT_MS);

  try {
    const manifest = await registry.get(task.sandboxId);
    if (!manifest) {
      await queue.fail(taskId, 'sandbox manifest not found');
      return { ok: false, error: 'sandbox manifest not found' };
    }

    const source = await registry.getScript(manifest.id, manifest.version);
    if (!source) {
      await queue.fail(taskId, 'sandbox script not found');
      return { ok: false, error: 'sandbox script not found' };
    }

    const ctx = buildContext(manifest, task);
    const entryName = manifest.entry || 'run';
    const entryFn = await loadEntry(source, entryName);

    const result = await entryFn(ctx, task.params ?? {});
    await queue.finish(taskId, JSON.stringify({ ok: true, result }));
    return { ok: true };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    try {
      await queue.fail(taskId, message);
    } catch {
      /* task may no longer be running */
    }
    return { ok: false, error: message };
  } finally {
    clearInterval(heartbeat);
  }
}

const api: ExecutorApi = {
  async ping() {
    return { pongAt: Date.now() };
  },
  async run(taskId: string) {
    return runTask(taskId);
  },
};

Comlink.expose(api);