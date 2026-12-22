import * as Comlink from 'comlink';

export interface OpfsEntry {
  name: string;
  path: string;
  kind: 'file' | 'directory';
  size: number;
  lastModified: number;
}

export interface OpfsStat {
  path: string;
  kind: 'file' | 'directory';
  size: number;
  lastModified: number;
  exists: boolean;
}

export interface OpfsApi {
  ready(): Promise<boolean>;
  list(path: string): Promise<OpfsEntry[]>;
  read(path: string): Promise<Uint8Array>;
  readText(path: string): Promise<string>;
  readRange(path: string, start: number, end: number): Promise<Uint8Array>;
  write(path: string, data: Uint8Array | string): Promise<void>;
  mkdir(path: string, recursive?: boolean): Promise<void>;
  stat(path: string): Promise<OpfsStat>;
  delete(path: string, recursive?: boolean): Promise<void>;
  copy(src: string, dst: string): Promise<void>;
  streamCopy(src: string, dst: string): Promise<void>;
  streamRead(path: string): Promise<ReadableStream<Uint8Array>>;
  streamWrite(path: string, stream: ReadableStream<Uint8Array>): Promise<void>;
}

function normalize(path: string): string {
  const parts = path.split('/').filter((p) => p.length > 0 && p !== '.');
  return parts.join('/');
}

async function getRoot(): Promise<FileSystemDirectoryHandle> {
  return navigator.storage.getDirectory();
}

async function resolveDir(
  path: string,
  create = false,
): Promise<FileSystemDirectoryHandle> {
  const root = await getRoot();
  const parts = normalize(path).split('/').filter(Boolean);
  let dir = root;
  for (const part of parts) {
    dir = await dir.getDirectoryHandle(part, { create });
  }
  return dir;
}

async function resolveParent(
  path: string,
  create = false,
): Promise<{ dir: FileSystemDirectoryHandle; name: string }> {
  const norm = normalize(path);
  const idx = norm.lastIndexOf('/');
  const parentPath = idx === -1 ? '' : norm.slice(0, idx);
  const name = idx === -1 ? norm : norm.slice(idx + 1);
  const dir = await resolveDir(parentPath, create);
  return { dir, name };
}

async function resolveFile(
  path: string,
  create = false,
): Promise<FileSystemFileHandle> {
  const { dir, name } = await resolveParent(path, create);
  return dir.getFileHandle(name, { create });
}

async function walk(
  dir: FileSystemDirectoryHandle,
  prefix: string,
  out: OpfsEntry[],
): Promise<void> {
  for await (const [name, handle] of dir.entries()) {
    const path = prefix ? `${prefix}/${name}` : name;
    if (handle.kind === 'directory') {
      out.push({
        name,
        path,
        kind: 'directory',
        size: 0,
        lastModified: 0,
      });
      await walk(handle as FileSystemDirectoryHandle, path, out);
    } else {
      const file = await (handle as FileSystemFileHandle).getFile();
      out.push({
        name,
        path,
        kind: 'file',
        size: file.size,
        lastModified: file.lastModified,
      });
    }
  }
}

const api: OpfsApi = {
  async ready() {
    try {
      await getRoot();
      return true;
    } catch {
      return false;
    }
  },

  async list(path: string) {
    const dir = await resolveDir(path, false);
    const out: OpfsEntry[] = [];
    await walk(dir, normalize(path), out);
    out.sort((a, b) => a.path.localeCompare(b.path));
    return out;
  },

  async read(path: string) {
    const handle = await resolveFile(path, false);
    const file = await handle.getFile();
    const buf = await file.arrayBuffer();
    return new Uint8Array(buf);
  },

  async readText(path: string) {
    const bytes = await api.read(path);
    return new TextDecoder().decode(bytes);
  },

  async readRange(path: string, start: number, end: number) {
    const handle = await resolveFile(path, false);
    const file = await handle.getFile();
    const size = file.size;
    let s = Math.floor(Number.isFinite(start) ? start : 0);
    let e = Math.floor(Number.isFinite(end) ? end : size);
    if (s < 0) s = 0;
    if (e < 0) e = 0;
    if (s > size) s = size;
    if (e > size) e = size;
    if (e < s) e = s;
    if (e === s) return new Uint8Array(0);
    const slice = file.slice(s, e);
    const buf = await slice.arrayBuffer();
    return new Uint8Array(buf);
  },

  async write(path: string, data: Uint8Array | string) {
    const handle = await resolveFile(path, true);
    const writable = await handle.createWritable();
    try {
      if (typeof data === 'string') {
        await writable.write(data);
      } else {
        await writable.write(data as unknown as BufferSource);
      }
    } finally {
      await writable.close();
    }
  },

  async mkdir(path: string, recursive = true) {
    const norm = normalize(path);
    if (!norm) return;
    if (recursive) {
      await resolveDir(norm, true);
      return;
    }
    const { dir, name } = await resolveParent(norm, false);
    await dir.getDirectoryHandle(name, { create: true });
  },

  async stat(path: string) {
    const norm = normalize(path);
    if (!norm) {
      return {
        path: '',
        kind: 'directory',
        size: 0,
        lastModified: 0,
        exists: true,
      };
    }
    try {
      const { dir, name } = await resolveParent(norm, false);
      try {
        const fh = await dir.getFileHandle(name, { create: false });
        const file = await fh.getFile();
        return {
          path: norm,
          kind: 'file',
          size: file.size,
          lastModified: file.lastModified,
          exists: true,
        };
      } catch {
        const dh = await dir.getDirectoryHandle(name, { create: false });
        void dh;
        return {
          path: norm,
          kind: 'directory',
          size: 0,
          lastModified: 0,
          exists: true,
        };
      }
    } catch {
      return {
        path: norm,
        kind: 'file',
        size: 0,
        lastModified: 0,
        exists: false,
      };
    }
  },

  async delete(path: string, recursive = true) {
    const { dir, name } = await resolveParent(path, false);
    await dir.removeEntry(name, { recursive });
  },

  async copy(src: string, dst: string) {
    const bytes = await api.read(src);
    await api.write(dst, bytes);
  },

  async streamCopy(src: string, dst: string) {
    const srcHandle = await resolveFile(src, false);
    const srcFile = await srcHandle.getFile();
    const dstHandle = await resolveFile(dst, true);
    const writable = await dstHandle.createWritable();
    try {
      const stream = srcFile.stream();
      const reader = stream.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          await writable.write(value as unknown as BufferSource);
        }
      }
    } finally {
      await writable.close();
    }
  },

  async streamRead(path: string) {
    const handle = await resolveFile(path, false);
    const file = await handle.getFile();
    return file.stream() as ReadableStream<Uint8Array>;
  },

  async streamWrite(path: string, stream: ReadableStream<Uint8Array>) {
    const handle = await resolveFile(path, true);
    const writable = await handle.createWritable();
    try {
      const reader = stream.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          await writable.write(value as unknown as BufferSource);
        }
      }
    } finally {
      await writable.close();
    }
  },
};

Comlink.expose(api);