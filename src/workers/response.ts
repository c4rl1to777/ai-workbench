// Pure response helpers shared by the executor worker and the test runner.
// Kept dependency-free so it can be imported from Node (scripts/test-sandbox-api.mjs)
// as well as from the browser worker.

export const MIME_TABLE: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  ico: 'image/x-icon',
  wasm: 'application/wasm',
  pdf: 'application/pdf',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  webm: 'video/webm',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
};

export function mimeForPath(path: string): string {
  const clean = path.split('?')[0].split('#')[0];
  const idx = clean.lastIndexOf('.');
  if (idx === -1) return 'application/octet-stream';
  const ext = clean.slice(idx + 1).toLowerCase();
  return MIME_TABLE[ext] ?? 'application/octet-stream';
}

export interface SandboxResponseInit {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Uint8Array | ReadableStream<Uint8Array> | null;
  contentType?: string;
  path?: string;
}

function findHeader(
  headers: Record<string, string> | undefined,
  name: string,
): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined;
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return String(v);
  }
  return undefined;
}

export interface NormalizedResponse {
  status: number;
  headers: Record<string, string>;
  body: string | Uint8Array | ReadableStream<Uint8Array> | null;
}

function isResponseLike(v: unknown): v is {
  status: number;
  headers: { forEach: (cb: (v: string, k: string) => void) => void };
  body: unknown;
} {
  return (
    !!v &&
    typeof v === 'object' &&
    typeof (v as { status?: unknown }).status === 'number' &&
    'headers' in (v as object) &&
    'body' in (v as object) &&
    typeof ((v as { headers?: { forEach?: unknown } }).headers?.forEach) ===
      'function'
  );
}

function normalizeBody(b: unknown): NormalizedResponse['body'] {
  if (b instanceof ReadableStream) {
    return b as ReadableStream<Uint8Array>;
  }
  if (b instanceof Uint8Array) {
    return b;
  }
  if (b instanceof ArrayBuffer) {
    return new Uint8Array(b);
  }
  if (typeof b === 'string') {
    return b;
  }
  if (b === null || b === undefined) {
    return null;
  }
  return String(b);
}

export function normalizeResponse(raw: unknown): NormalizedResponse {
  if (raw === null || raw === undefined) {
    return { status: 204, headers: {}, body: null };
  }
  if (typeof raw === 'string') {
    return {
      status: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
      body: raw,
    };
  }
  if (raw instanceof Uint8Array) {
    return {
      status: 200,
      headers: { 'content-type': 'application/octet-stream' },
      body: raw,
    };
  }
  if (raw instanceof ArrayBuffer) {
    return {
      status: 200,
      headers: { 'content-type': 'application/octet-stream' },
      body: new Uint8Array(raw),
    };
  }
  if (raw instanceof ReadableStream) {
    return {
      status: 200,
      headers: { 'content-type': 'application/octet-stream' },
      body: raw as ReadableStream<Uint8Array>,
    };
  }
  if (isResponseLike(raw)) {
    const headers: Record<string, string> = {};
    const h = raw.headers as {
      forEach?: (cb: (v: string, k: string) => void) => void;
    };
    if (h && typeof h.forEach === 'function') {
      h.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
    }
    if (!headers['content-type']) {
      headers['content-type'] = 'application/octet-stream';
    }
    return { status: raw.status, headers, body: normalizeBody(raw.body) };
  }
  if (typeof raw === 'object') {
    const obj = raw as SandboxResponseInit;
    const status =
      typeof obj.status === 'number' && Number.isFinite(obj.status)
        ? Math.floor(obj.status)
        : 200;
    const headers: Record<string, string> = {};
    if (obj.headers && typeof obj.headers === 'object') {
      for (const [k, v] of Object.entries(obj.headers)) {
        headers[k.toLowerCase()] = String(v);
      }
    }
    const explicitHeader = findHeader(obj.headers, 'content-type');
    if (explicitHeader !== undefined) {
      headers['content-type'] = explicitHeader;
    } else if (obj.contentType) {
      headers['content-type'] = obj.contentType;
    } else if (typeof obj.path === 'string' && obj.path.length > 0) {
      headers['content-type'] = mimeForPath(obj.path);
    } else if (!headers['content-type']) {
      headers['content-type'] = 'application/octet-stream';
    }
    return { status, headers, body: normalizeBody(obj.body) };
  }
  return {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(raw),
  };
}