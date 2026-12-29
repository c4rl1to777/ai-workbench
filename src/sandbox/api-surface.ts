/**
 * Single source of truth for the sandbox `ctx` capability surface.
 *
 * The ctx object is defined in src/workers/executor.ts (buildContext); this
 * file describes what that object exposes. getSandboxApi() returns what this
 * describes, and createSandbox validates scripts against it. If you add or
 * remove a method on ctx in executor.ts, update this file — the AI tool and
 * the authoring-time validator both read from here.
 */

export interface CtxMethodInfo {
  name: string;
  signature: string;
  permission?: string;
  description: string;
}

export interface CtxNamespaceInfo {
  name: string;
  description: string;
  methods: CtxMethodInfo[];
}

export interface CtxPropertyInfo {
  name: string;
  type: string;
  description: string;
}

export interface PermissionInfo {
  name: string;
  description: string;
  usedBy: string[];
}

export interface SandboxApiSurface {
  ctx: {
    namespaces: CtxNamespaceInfo[];
    methods: CtxMethodInfo[];
    properties: CtxPropertyInfo[];
  };
  permissions: PermissionInfo[];
  script_format: {
    esm: boolean;
    entry_signature: string;
    forbidden: string[];
  };
}

export const CTX_NAMESPACES: CtxNamespaceInfo[] = [
  {
    name: 'fs',
    description: 'OPFS file access. Paths are relative to the OPFS root.',
    methods: [
      {
        name: 'read',
        signature: 'read(path: string): Promise<string>',
        permission: 'opfs:read',
        description: 'Read a file as UTF-8 text.',
      },
      {
        name: 'readBinary',
        signature: 'readBinary(path: string): Promise<Uint8Array>',
        permission: 'opfs:read',
        description: 'Read a file as raw bytes.',
      },
      {
        name: 'readRange',
        signature: 'readRange(path: string, start: number, end: number): Promise<Uint8Array>',
        permission: 'opfs:read',
        description: 'Read a byte range [start, end) of a file.',
      },
      {
        name: 'write',
        signature: 'write(path: string, data: string | Uint8Array): Promise<void>',
        permission: 'opfs:write',
        description: 'Write text or binary data to a file (creates parent dirs).',
      },
      {
        name: 'list',
        signature: 'list(path: string): Promise<Array<{ name: string; path: string; size: number }>>',
        permission: 'opfs:read',
        description: 'List files in a directory.',
      },
      {
        name: 'stat',
        signature: 'stat(path: string): Promise<{ kind: "file"|"directory"; size: number; lastModified: number; exists: boolean }>',
        permission: 'opfs:read',
        description: 'Stat a file or directory.',
      },
    ],
  },
  {
    name: 'audio',
    description: 'Native audio decoding (worker-safe).',
    methods: [
      {
        name: 'decode',
        signature: 'decode(bytes: Uint8Array, opts?: { sampleRate?: number }): Promise<{ samples: Float32Array; sampleRate: number; durationSec: number }>',
        permission: 'net:fetch',
        description: 'Decode an audio file to mono Float32 samples.',
      },
    ],
  },
  {
    name: 'service',
    description: 'Call a registered host service (requires net:service:<id>).',
    methods: [
      {
        name: 'call',
        signature: 'call(operation: string, args?: Record<string, unknown>): Promise<{ ok: boolean; data?: unknown; error?: string }>',
        permission: 'net:service:<id>',
        description: 'Invoke an operation on a declared service.',
      },
    ],
  },
];

export const CTX_METHODS: CtxMethodInfo[] = [
  {
    name: 'fetch',
    signature: 'fetch(url: string, opts?: RequestInit): Promise<Response>',
    permission: 'net:fetch',
    description: 'Fetch a URL from the worker.',
  },
  {
    name: 'progress',
    signature: 'progress(pct: number): Promise<void>',
    description: 'Report task progress (0-100).',
  },
  {
    name: 'log',
    signature: 'log(line: string): Promise<void>',
    description: 'Append a line to the task log.',
  },
  {
    name: 'checkpoint',
    signature: 'checkpoint(data: unknown): Promise<void>',
    description: 'Persist a checkpoint for resume.',
  },
];

export const CTX_PROPERTIES: CtxPropertyInfo[] = [
  {
    name: 'params',
    type: 'Record<string, unknown>',
    description: 'Input params object (from manifest.inputSchema).',
  },
  {
    name: 'resumeData',
    type: 'unknown',
    description: 'Checkpoint data from a prior run, or null.',
  },
];

export const PERMISSIONS: PermissionInfo[] = [
  {
    name: 'opfs:read',
    description: 'Read files from OPFS.',
    usedBy: ['ctx.fs.read', 'ctx.fs.readBinary', 'ctx.fs.readRange', 'ctx.fs.list', 'ctx.fs.stat'],
  },
  {
    name: 'opfs:write',
    description: 'Write files to OPFS.',
    usedBy: ['ctx.fs.write'],
  },
  {
    name: 'net:fetch',
    description: 'Fetch URLs and decode audio.',
    usedBy: ['ctx.fetch', 'ctx.audio.decode'],
  },
  {
    name: 'net:transcribe',
    description: 'Fetch URLs for transcription.',
    usedBy: ['ctx.fetch', 'ctx.audio.decode'],
  },
  {
    name: 'local:read',
    description: 'Read from a mounted local folder.',
    usedBy: [],
  },
  {
    name: 'local:write',
    description: 'Write to a mounted local folder.',
    usedBy: [],
  },
  {
    name: 'ai:complete',
    description: 'Call an AI completion endpoint.',
    usedBy: [],
  },
  {
    name: 'net:service:<id>',
    description: 'Call a specific registered service.',
    usedBy: ['ctx.service.call'],
  },
];

export const SCRIPT_FORMAT = {
  esm: true,
  entry_signature: 'export async function <entry>(ctx, params) { ... }',
  forbidden: [
    'eval()',
    'new Function()',
    'top-level return',
    'setTimeout with a string body',
  ],
};

export function getSandboxApiSurface(): SandboxApiSurface {
  return {
    ctx: {
      namespaces: CTX_NAMESPACES,
      methods: CTX_METHODS,
      properties: CTX_PROPERTIES,
    },
    permissions: PERMISSIONS,
    script_format: SCRIPT_FORMAT,
  };
}

/** All known ctx namespace names (e.g. "fs", "audio", "service"). */
export const KNOWN_CTX_NAMESPACES: Set<string> = new Set(
  CTX_NAMESPACES.map((n) => n.name),
);

/** All known top-level ctx method names (e.g. "fetch", "progress"). */
export const KNOWN_CTX_METHODS: Set<string> = new Set(
  CTX_METHODS.map((m) => m.name),
);

/** Map of namespace name → set of its method names. */
export const KNOWN_CTX_NAMESPACE_METHODS: Map<string, Set<string>> = new Map(
  CTX_NAMESPACES.map((n) => [n.name, new Set(n.methods.map((m) => m.name))]),
);

/** Map of namespace name → ordered list of its method names (for hints). */
export const CTX_NAMESPACE_METHOD_LIST: Map<string, string[]> = new Map(
  CTX_NAMESPACES.map((n) => [n.name, n.methods.map((m) => m.name)]),
);

/** All known ctx property names (e.g. "params", "resumeData"). */
export const KNOWN_CTX_PROPERTIES: Set<string> = new Set(
  CTX_PROPERTIES.map((p) => p.name),
);

/** Levenshtein distance for "did you mean" suggestions. */
export function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

/** Return the closest candidate to `name`, or null if none is close enough. */
export function suggestClosest(name: string, candidates: string[]): string | null {
  let best: string | null = null;
  let bestDist = Infinity;
  const lower = name.toLowerCase();
  for (const c of candidates) {
    const d = editDistance(lower, c.toLowerCase());
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  // Only suggest if reasonably close (within ~half the length).
  const threshold = Math.max(2, Math.ceil(name.length / 2));
  return best !== null && bestDist <= threshold ? best : null;
}