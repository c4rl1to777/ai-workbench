import * as Comlink from 'comlink';
import type { OpfsApi } from '../workers/opfs';
import { getDb } from '../shared/idb';

const HANDLE_KEY = 'local-folder-handle';

export interface MountedFolder {
  name: string;
  mountedAt: number;
  authorized: boolean;
}

export interface LocalMountState {
  mounted: boolean;
  name?: string;
  authorized: boolean;
  needsPermission: boolean;
}

let opfsProxy: Comlink.Remote<OpfsApi> | null = null;
let worker: Worker | null = null;

export function getOpfs(): Comlink.Remote<OpfsApi> {
  if (!opfsProxy) {
    worker = new Worker(new URL('../workers/opfs.ts', import.meta.url), {
      type: 'module',
    });
    opfsProxy = Comlink.wrap<OpfsApi>(worker);
  }
  return opfsProxy;
}

export async function saveFolderHandle(
  handle: FileSystemDirectoryHandle,
): Promise<void> {
  const db = await getDb();
  await db.put('kv', handle, HANDLE_KEY);
}

export async function loadFolderHandle(): Promise<FileSystemDirectoryHandle | null> {
  const db = await getDb();
  const handle = await db.get('kv', HANDLE_KEY);
  if (handle && typeof (handle as FileSystemDirectoryHandle).queryPermission === 'function') {
    return handle as FileSystemDirectoryHandle;
  }
  return null;
}

export async function clearFolderHandle(): Promise<void> {
  const db = await getDb();
  await db.delete('kv', HANDLE_KEY);
}

export async function mountLocalFolder(): Promise<MountedFolder | null> {
  const picker = (window as unknown as {
    showDirectoryPicker?: (opts?: { mode?: string }) => Promise<FileSystemDirectoryHandle>;
  }).showDirectoryPicker;
  if (!picker) {
    throw new Error('showDirectoryPicker not supported in this browser');
  }
  const handle = await picker({ mode: 'readwrite' });
  await saveFolderHandle(handle);
  return {
    name: handle.name,
    mountedAt: Date.now(),
    authorized: true,
  };
}

export async function getMountState(): Promise<LocalMountState> {
  const handle = await loadFolderHandle();
  if (!handle) {
    return { mounted: false, authorized: false, needsPermission: false };
  }
  let perm: PermissionState = 'prompt';
  try {
    perm = await handle.queryPermission({ mode: 'readwrite' });
  } catch {
    perm = 'prompt';
  }
  return {
    mounted: true,
    name: handle.name,
    authorized: perm === 'granted',
    needsPermission: perm !== 'granted',
  };
}

export async function reauthorizeMount(): Promise<boolean> {
  const handle = await loadFolderHandle();
  if (!handle) return false;
  try {
    const perm = await handle.requestPermission({ mode: 'readwrite' });
    return perm === 'granted';
  } catch {
    return false;
  }
}

async function walkLocal(
  dir: FileSystemDirectoryHandle,
  prefix: string,
  out: Array<{ path: string; file: File }>,
): Promise<void> {
  for await (const [name, handle] of dir.entries()) {
    const path = prefix ? `${prefix}/${name}` : name;
    if (handle.kind === 'directory') {
      await walkLocal(handle as FileSystemDirectoryHandle, path, out);
    } else {
      const file = await (handle as FileSystemFileHandle).getFile();
      out.push({ path, file });
    }
  }
}

export async function copyLocalToOPFS(
  destRoot = 'local',
  onProgress?: (done: number, total: number, path: string) => void,
): Promise<{ copied: number; total: number }> {
  const handle = await loadFolderHandle();
  if (!handle) {
    throw new Error('No local folder mounted');
  }
  let perm: PermissionState = 'prompt';
  try {
    perm = await handle.queryPermission({ mode: 'readwrite' });
  } catch {
    perm = 'prompt';
  }
  if (perm !== 'granted') {
    const granted = await handle.requestPermission({ mode: 'readwrite' });
    if (granted !== 'granted') {
      throw new Error('Permission to local folder was denied');
    }
  }

  const opfs = getOpfs();
  const entries: Array<{ path: string; file: File }> = [];
  await walkLocal(handle, '', entries);

  const total = entries.length;
  let copied = 0;

  await opfs.mkdir(destRoot, true);

  for (const entry of entries) {
    const dst = `${destRoot}/${entry.path}`;
    const idx = dst.lastIndexOf('/');
    if (idx > 0) {
      await opfs.mkdir(dst.slice(0, idx), true);
    }
    const buf = new Uint8Array(await entry.file.arrayBuffer());
    await opfs.write(dst, buf);
    copied += 1;
    onProgress?.(copied, total, entry.path);
  }

  return { copied, total };
}

export async function uploadFilesToOPFS(
  files: File[],
  destRoot = 'uploads',
): Promise<{ copied: number }> {
  const opfs = getOpfs();
  await opfs.mkdir(destRoot, true);
  let copied = 0;
  for (const file of files) {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    const dst = `${destRoot}/${rel}`;
    const idx = dst.lastIndexOf('/');
    if (idx > 0) {
      await opfs.mkdir(dst.slice(0, idx), true);
    }
    const buf = new Uint8Array(await file.arrayBuffer());
    await opfs.write(dst, buf);
    copied += 1;
  }
  return { copied };
}