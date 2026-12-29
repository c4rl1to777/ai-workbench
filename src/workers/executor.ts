import * as Comlink from 'comlink';
import { queue } from '../sandbox/queue';
import { registry } from '../sandbox/registry';
import {
  hasPermission,
  isServicePermission,
  servicePermissionId,
  type Permission,
  type SandboxManifest,
} from '../sandbox/manifest';
import { callService } from '../services/call';
import type { TaskRecord } from '../shared/types';
import {
  MIME_TABLE,
  mimeForPath,
  normalizeResponse,
  type NormalizedResponse,
  type SandboxResponseInit,
} from './response';
import {
  KNOWN_CTX_NAMESPACE_METHODS,
  CTX_NAMESPACE_METHOD_LIST,
  suggestClosest,
} from '../sandbox/api-surface';

export { MIME_TABLE, mimeForPath, normalizeResponse };
export type { NormalizedResponse, SandboxResponseInit };

export interface RunResult {
  ok: boolean;
  error?: string;
}

export interface ExecutorApi {
  ping(): Promise<{ pongAt: number }>;
  run(taskId: string): Promise<RunResult>;
  runEntry(
    sandboxId: string,
    params: Record<string, unknown>,
  ): Promise<NormalizedResponse>;
  evictWarm(sandboxId: string, version?: string): Promise<void>;
  evictAllWarm(): Promise<void>;
  warmCount(): Promise<number>;
}

const WORKER_ID = `executor-${Math.random().toString(36).slice(2, 10)}`;
const HEARTBEAT_MS = 5000;

function hasPerm(
  manifest: SandboxManifest,
  perm: Permission,
  path?: string,
): boolean {
  return hasPermission(manifest.permissions, perm, path);
}

function permissionDenied(cap: string): Error {
  return new Error(`permission denied: ${cap}`);
}

/**
 * When a sandbox throws "X is not a function" where X is ctx.<ns>.<method>,
 * append a hint listing the available methods on ctx.<ns>. Reads the method
 * list from src/sandbox/api-surface.ts (single source of truth).
 */
function augmentCtxError(message: string): string {
  const m = /ctx\.([A-Za-z_$][A-Za-z0-9_$]*)\.([A-Za-z_$][A-Za-z0-9_$]*)\s+is not a function/.exec(
    message,
  );
  if (!m) return message;
  const ns = m[1];
  const method = m[2];
  const methods = KNOWN_CTX_NAMESPACE_METHODS.get(ns);
  if (!methods || methods.has(method)) return message;
  const available = CTX_NAMESPACE_METHOD_LIST.get(ns) ?? [];
  const suggestion = suggestClosest(method, available);
  const hint =
    `Hint: ctx.${ns} methods are ${available.join(', ')}.` +
    (suggestion ? ` Did you mean ctx.${ns}.${suggestion}?` : '');
  return `${message}. ${hint}`;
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

async function opfsReadRange(
  path: string,
  start: number,
  end: number,
): Promise<Uint8Array> {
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
  const size = blob.size;
  let s = Math.floor(Number.isFinite(start) ? start : 0);
  let e = Math.floor(Number.isFinite(end) ? end : size);
  if (s < 0) s = 0;
  if (e < 0) e = 0;
  if (s > size) s = size;
  if (e > size) e = size;
  if (e < s) e = s;
  if (e === s) return new Uint8Array(0);
  const slice = blob.slice(s, e);
  return new Uint8Array(await slice.arrayBuffer());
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

async function opfsStat(path: string): Promise<SandboxStat> {
  const parts = path.split('/').filter(Boolean);
  if (parts.length === 0) {
    return { kind: 'directory', size: 0, lastModified: 0, exists: true };
  }
  const name = parts.pop() as string;
  try {
    const root = await getOpfsRoot();
    let dir = root;
    for (const part of parts) {
      dir = await dir.getDirectoryHandle(part);
    }
    try {
      const fh = await dir.getFileHandle(name);
      const file = await fh.getFile();
      return {
        kind: 'file',
        size: file.size,
        lastModified: file.lastModified,
        exists: true,
      };
    } catch {
      await dir.getDirectoryHandle(name);
      return { kind: 'directory', size: 0, lastModified: 0, exists: true };
    }
  } catch {
    return { kind: 'file', size: 0, lastModified: 0, exists: false };
  }
}

async function opfsList(
  path: string,
): Promise<Array<{ name: string; path: string; size: number }>> {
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
}

// MIME_TABLE, mimeForPath, normalizeResponse, NormalizedResponse and
// SandboxResponseInit live in ./response.ts and are re-exported above.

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

export interface SandboxStat {
  kind: 'file' | 'directory';
  size: number;
  lastModified: number;
  exists: boolean;
}

interface SandboxContext {
  fs: {
    read(path: string): Promise<string>;
    readBinary(path: string): Promise<Uint8Array>;
    readRange(path: string, start: number, end: number): Promise<Uint8Array>;
    write(path: string, data: string | Uint8Array): Promise<void>;
    list(path: string): Promise<Array<{ name: string; path: string; size: number }>>;
    stat(path: string): Promise<SandboxStat>;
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
  service: {
    call(
      operation: string,
      args?: Record<string, unknown>,
    ): Promise<{ ok: boolean; data?: unknown; error?: string }>;
  };
}

function buildContext(
  manifest: SandboxManifest,
  task: TaskRecord,
): SandboxContext {
  const canFetch =
    hasPerm(manifest, 'net:fetch') || hasPerm(manifest, 'net:transcribe');
  const canAudioDecode = canFetch;

  return {
    fs: {
      async read(path: string): Promise<string> {
        if (!hasPerm(manifest, 'opfs:read', path)) {
          throw permissionDenied('opfs:read:' + path);
        }
        return opfsRead(path);
      },
      async readBinary(path: string): Promise<Uint8Array> {
        if (!hasPerm(manifest, 'opfs:read', path)) {
          throw permissionDenied('opfs:read:' + path);
        }
        return opfsReadBinary(path);
      },
      async readRange(
        path: string,
        start: number,
        end: number,
      ): Promise<Uint8Array> {
        if (!hasPerm(manifest, 'opfs:read', path)) {
          throw permissionDenied('opfs:read:' + path);
        }
        return opfsReadRange(path, start, end);
      },
      async write(path: string, data: string | Uint8Array): Promise<void> {
        if (!hasPerm(manifest, 'opfs:write', path)) {
          throw permissionDenied('opfs:write:' + path);
        }
        return opfsWrite(path, data);
      },
      async list(
        path: string,
      ): Promise<Array<{ name: string; path: string; size: number }>> {
        if (!hasPerm(manifest, 'opfs:read', path)) {
          throw permissionDenied('opfs:read:' + path);
        }
        return opfsList(path);
      },
      async stat(path: string): Promise<SandboxStat> {
        if (!hasPerm(manifest, 'opfs:read', path)) {
          throw permissionDenied('opfs:read:' + path);
        }
        return opfsStat(path);
      },
    },
    async fetch(url: string, opts?: RequestInit): Promise<Response> {
      if (!canFetch) throw permissionDenied('net:fetch');
      return globalThis.fetch(url, opts);
    },
    async progress(pct: number): Promise<void> {
      if (task.id.startsWith('entry-')) return;
      await patchTask(task.id, { progress: pct });
    },
    async log(line: string): Promise<void> {
      if (task.id.startsWith('entry-')) return;
      const current = await queue.get(task.id);
      const prev = (current as unknown as { logs?: string[] } | null)?.logs ?? [];
      await patchTask(task.id, {
        logs: [...prev, line],
      } as unknown as Partial<TaskRecord>);
    },
    async checkpoint(data: unknown): Promise<void> {
      if (task.id.startsWith('entry-')) return;
      await queue.setCheckpoint(task.id, data);
    },
    params: task.params ?? {},
    resumeData: task.checkpoint ?? null,
    service: {
      async call(
        operation: string,
        args: Record<string, unknown> = {},
      ): Promise<{ ok: boolean; data?: unknown; error?: string }> {
        const serviceIds = manifest.permissions
          .filter((p) => isServicePermission(p))
          .map((p) => servicePermissionId(p))
          .filter((id): id is string => id !== null);
        if (serviceIds.length === 0) {
          throw permissionDenied('net:service');
        }
        // The sandbox may declare one or more net:service:<id> permissions.
        // Try each declared service; the first that declares the operation wins.
        let lastError = `no declared service supports operation '${operation}'`;
        for (const serviceId of serviceIds) {
          const res = await callService(serviceId, operation, args);
          if (res.ok) return res;
          if (
            res.error &&
            res.error.includes('does not declare capability')
          ) {
            lastError = res.error;
            continue;
          }
          return res;
        }
        return { ok: false, error: lastError };
      },
    },
    audio: {
      async decode(bytes: Uint8Array, opts?: { sampleRate?: number }) {
        if (!canAudioDecode) throw permissionDenied('net:fetch');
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

interface WarmEntry {
  url: string;
  mod: Record<string, unknown>;
}

const warmCache = new Map<string, WarmEntry>();

function warmKey(sandboxId: string, version: string): string {
  return `${sandboxId}@${version}`;
}

export function evictWarm(sandboxId: string, version?: string): void {
  if (version !== undefined) {
    const key = warmKey(sandboxId, version);
    const entry = warmCache.get(key);
    if (entry) {
      URL.revokeObjectURL(entry.url);
      warmCache.delete(key);
    }
    return;
  }
  for (const [key, entry] of warmCache) {
    if (key.startsWith(sandboxId + '@')) {
      URL.revokeObjectURL(entry.url);
      warmCache.delete(key);
    }
  }
}

export function warmCacheSize(): number {
  return warmCache.size;
}

export function evictAllWarm(): void {
  for (const entry of warmCache.values()) {
    URL.revokeObjectURL(entry.url);
  }
  warmCache.clear();
}

async function loadEntry(
  source: string,
  entryName: string,
  sandboxId?: string,
  version?: string,
): Promise<(ctx: SandboxContext, params: Record<string, unknown>) => unknown> {
  let mod: Record<string, unknown>;
  if (sandboxId && version) {
    const key = warmKey(sandboxId, version);
    const cached = warmCache.get(key);
    if (cached) {
      mod = cached.mod;
    } else {
      const blob = new Blob([source], { type: 'text/javascript' });
      const url = URL.createObjectURL(blob);
      try {
        mod = (await import(/* @vite-ignore */ url)) as Record<string, unknown>;
      } catch (e) {
        URL.revokeObjectURL(url);
        throw e;
      }
      warmCache.set(key, { url, mod });
    }
  } else {
    const blob = new Blob([source], { type: 'text/javascript' });
    const url = URL.createObjectURL(blob);
    try {
      mod = (await import(/* @vite-ignore */ url)) as Record<string, unknown>;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const fn = mod[entryName] ?? mod.default;
  if (typeof fn !== 'function') {
    throw new Error(`entry '${entryName}' not found in sandbox script`);
  }
  return fn as (ctx: SandboxContext, params: Record<string, unknown>) => unknown;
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
    const entryFn = await loadEntry(
      source,
      entryName,
      manifest.id,
      manifest.version,
    );

    const result = await entryFn(ctx, task.params ?? {});
    const normalized = normalizeResponse(result);
    // A ReadableStream body cannot be JSON-serialized into the task record.
    // Persist a marker instead; the stream is only meaningful for runEntry.
    const serializable =
      normalized.body instanceof ReadableStream
        ? { ...normalized, body: '[stream]' }
        : normalized;
    await queue.finish(
      taskId,
      JSON.stringify({ ok: true, result, response: serializable }),
    );
    return { ok: true };
  } catch (e) {
    const rawMessage = e instanceof Error ? e.message : String(e);
    const message = augmentCtxError(rawMessage);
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

async function runEntry(
  sandboxId: string,
  params: Record<string, unknown>,
): Promise<NormalizedResponse> {
  const manifest = await registry.get(sandboxId);
  if (!manifest) {
    return {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
      body: `sandbox not found: ${sandboxId}`,
    };
  }
  const source = await registry.getScript(manifest.id, manifest.version);
  if (!source) {
    return {
      status: 500,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
      body: `sandbox script not found: ${sandboxId}`,
    };
  }
  const syntheticTask: TaskRecord = {
    id: `entry-${Date.now().toString(36)}`,
    sandboxId,
    status: 'running',
    prompt: '',
    params,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  // runEntry is used by the Service Worker bridge for fetch-style requests.
  // It must not write to the task store (progress/log/checkpoint are no-ops
  // for synthetic tasks that don't exist in IDB).
  const ctx = buildContext(manifest, syntheticTask);
  const entryName = manifest.entry || 'run';
  try {
    const entryFn = await loadEntry(
      source,
      entryName,
      manifest.id,
      manifest.version,
    );
    const result = await entryFn(ctx, params);
    const normalized = normalizeResponse(result);
    if (!normalized.headers['content-type']) {
      const path = typeof params.path === 'string' ? params.path : '';
      normalized.headers['content-type'] = mimeForPath(path);
    }
    return normalized;
  } catch (e) {
    const rawMessage = e instanceof Error ? e.message : String(e);
    const message = augmentCtxError(rawMessage);
    return {
      status: 500,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
      body: `sandbox error: ${message}`,
    };
  }
}

const api: ExecutorApi = {
  async ping() {
    return { pongAt: Date.now() };
  },
  async run(taskId: string) {
    return runTask(taskId);
  },
  async runEntry(sandboxId: string, params: Record<string, unknown>) {
    return runEntry(sandboxId, params);
  },
  async evictWarm(sandboxId: string, version?: string) {
    evictWarm(sandboxId, version);
  },
  async evictAllWarm() {
    evictAllWarm();
  },
  async warmCount() {
    return warmCache.size;
  },
};

Comlink.expose(api);