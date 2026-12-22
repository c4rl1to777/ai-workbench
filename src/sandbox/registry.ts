import { getDb } from '../shared/idb';
import {
  SandboxManifestSchema,
  type SandboxManifest,
} from './manifest';

const SANDBOX_ROOT = 'opfs://sandboxes';

function scriptPath(id: string, version: string): string {
  return `${SANDBOX_ROOT}/${id}/${version}.js`;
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

async function ensureDir(
  root: FileSystemDirectoryHandle,
  parts: string[],
): Promise<FileSystemDirectoryHandle> {
  let dir = root;
  for (const part of parts) {
    dir = await dir.getDirectoryHandle(part, { create: true });
  }
  return dir;
}

async function writeScript(
  id: string,
  version: string,
  source: string,
): Promise<void> {
  const root = await getOpfsRoot();
  const dir = await ensureDir(root, ['sandboxes', id]);
  const file = await dir.getFileHandle(`${version}.js`, { create: true });
  const writable = await file.createWritable();
  await writable.write(source);
  await writable.close();
}

async function readScript(
  id: string,
  version: string,
): Promise<string | null> {
  try {
    const root = await getOpfsRoot();
    const dir = await ensureDir(root, ['sandboxes', id]);
    const file = await dir.getFileHandle(`${version}.js`);
    const blob = await file.getFile();
    return await blob.text();
  } catch {
    return null;
  }
}

async function removeScript(id: string, version: string): Promise<void> {
  try {
    const root = await getOpfsRoot();
    const dir = await ensureDir(root, ['sandboxes', id]);
    await dir.removeEntry(`${version}.js`);
  } catch {
    // ignore missing
  }
}

export interface RegisterInput {
  manifest: SandboxManifest;
  script: string;
}

export async function register(input: RegisterInput): Promise<SandboxManifest> {
  const manifest = SandboxManifestSchema.parse(input.manifest);
  const db = await getDb();
  await db.put('sandboxes', manifest);
  await writeScript(manifest.id, manifest.version, input.script);
  return manifest;
}

export async function list(): Promise<SandboxManifest[]> {
  const db = await getDb();
  const all = await db.getAll('sandboxes');
  return all.sort((a, b) => a.name.localeCompare(b.name));
}

export async function get(id: string): Promise<SandboxManifest | null> {
  if (!id) return null;
  const db = await getDb();
  const found = await db.get('sandboxes', id);
  return found ?? null;
}

export async function getScript(
  id: string,
  version: string,
): Promise<string | null> {
  return readScript(id, version);
}

export async function update(
  id: string,
  patch: Partial<SandboxManifest>,
  script?: string,
): Promise<SandboxManifest> {
  const db = await getDb();
  const existing = await db.get('sandboxes', id);
  if (!existing) {
    throw new Error(`sandbox not found: ${id}`);
  }
  const merged = SandboxManifestSchema.parse({ ...existing, ...patch, id });
  await db.put('sandboxes', merged);
  if (script !== undefined) {
    await writeScript(merged.id, merged.version, script);
  }
  return merged;
}

export async function unregister(id: string): Promise<void> {
  const db = await getDb();
  const existing = await db.get('sandboxes', id);
  if (existing) {
    await removeScript(existing.id, existing.version);
  }
  await db.delete('sandboxes', id);
}

export async function duplicate(
  id: string,
  newId: string,
  newName?: string,
): Promise<SandboxManifest> {
  const existing = await get(id);
  if (!existing) {
    throw new Error(`sandbox not found: ${id}`);
  }
  const script = (await getScript(existing.id, existing.version)) ?? '';
  const copy: SandboxManifest = {
    ...existing,
    id: newId,
    name: newName ?? `${existing.name} (copy)`,
  };
  return register({ manifest: copy, script });
}

export const registry = {
  register,
  list,
  get,
  getScript,
  update,
  unregister,
  duplicate,
  scriptPath,
};