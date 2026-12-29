import { serviceRegistry } from './registry';
import type { Service, CustomOperation } from './types';

export type HostOperation =
  | 'health.check'
  | 'discovery.get'
  | 'status.get'
  | 'workspaces.list'
  | 'workspaces.get'
  | 'workspaces.create'
  | 'workspaces.delete'
  | 'exec.run'
  | 'files.list'
  | 'files.read'
  | 'files.write'
  | 'files.delete'
  | 'files.mkdir'
  | 'serve.start'
  | 'serve.list'
  | 'serve.get'
  | 'serve.stop'
  | 'serve.stopAll'
  | 'audit.list'
  | 'tokens.list'
  | 'tokens.create'
  | 'tokens.revoke'
  | 'peers.list'
  | 'peers.invite'
  | 'peers.accept'
  | 'peers.reject'
  | 'peers.revoke';

export interface CallServiceResult {
  ok: boolean;
  data?: unknown;
  error?: string;
}

export interface ServiceCallTrace {
  ts: number;
  serviceId: string;
  operation: string;
  method: string;
  url: string;
  requestBody?: unknown;
  httpStatus?: number;
  responseBody?: unknown;
  error?: string;
  durationMs: number;
  hadToken: boolean;
}

const TRACE_LIMIT = 200;
const traceLog: ServiceCallTrace[] = [];

// ── Global diagnostic log ────────────────────────────────────────────────
// Every service call, discovery probe, token resolution and capability gate
// decision is appended here so the user can see 100% of what happened in the
// browser. Exposed on window.__aiwbLog and via the getServiceCallTrace tool.
export interface DiagEntry {
  ts: number;
  level: 'debug' | 'info' | 'warn' | 'error';
  tag: string;
  message: string;
  data?: unknown;
}

const DIAG_LIMIT = 2000;
const diagLog: DiagEntry[] = [];

export function diag(
  level: DiagEntry['level'],
  tag: string,
  message: string,
  data?: unknown,
): void {
  const entry: DiagEntry = { ts: Date.now(), level, tag, message, data };
  diagLog.push(entry);
  if (diagLog.length > DIAG_LIMIT) {
    diagLog.splice(0, diagLog.length - DIAG_LIMIT);
  }
  try {
    const fn =
      level === 'error'
        ? console.error
        : level === 'warn'
          ? console.warn
          : console.debug;
    // eslint-disable-next-line no-console
    fn(`[aiwb:${tag}] ${message}`, data ?? '');
  } catch {
    /* ignore */
  }
  try {
    const g = globalThis as any;
    if (!g.__aiwbLog) g.__aiwbLog = [];
    g.__aiwbLog.push(entry);
    if (g.__aiwbLog.length > DIAG_LIMIT) {
      g.__aiwbLog.splice(0, g.__aiwbLog.length - DIAG_LIMIT);
    }
  } catch {
    /* ignore */
  }
}

export function getDiagLog(): DiagEntry[] {
  return diagLog.slice();
}

export function clearDiagLog(): void {
  diagLog.length = 0;
  try {
    const g = globalThis as any;
    if (g.__aiwbLog) g.__aiwbLog.length = 0;
  } catch {
    /* ignore */
  }
}

function pushTrace(trace: ServiceCallTrace): void {
  traceLog.push(trace);
  if (traceLog.length > TRACE_LIMIT) {
    traceLog.splice(0, traceLog.length - TRACE_LIMIT);
  }
  diag(
    trace.error ? 'error' : 'info',
    'service-call',
    `${trace.operation} ${trace.method} ${trace.url} -> ` +
      `${trace.httpStatus ?? 'ERR'} (${trace.durationMs}ms)` +
      (trace.error ? ` error=${trace.error}` : '') +
      ` hadToken=${trace.hadToken}`,
    trace,
  );
}

export function getServiceCallTrace(): ServiceCallTrace[] {
  return traceLog.slice();
}

// Expose the trace on window too, so the user can inspect it from the
// browser console without going through a tool call:
//   __aiwbGetTrace()  → array of ServiceCallTrace
//   __aiwbGetDiag()   → array of DiagEntry (already exposed above)
try {
  const g = globalThis as any;
  if (typeof g === 'object') {
    g.__aiwbGetTrace = getServiceCallTrace;
    g.__aiwbClearTrace = clearServiceCallTrace;
  }
} catch {
  /* ignore */
}

// Expose the diagnostic log on window for the browser console.
try {
  const g = globalThis as any;
  if (typeof g === 'object') {
    g.__aiwbDiag = diag;
    g.__aiwbGetDiag = getDiagLog;
    g.__aiwbClearDiag = clearDiagLog;
  }
} catch {
  /* ignore */
}

export function clearServiceCallTrace(): void {
  traceLog.length = 0;
}

interface OperationDef {
  method: string;
  path: (args: Record<string, unknown>) => string;
  // When true, args are sent as query params (GET/DELETE) instead of a body.
  query?: boolean;
}

function wsId(a: Record<string, unknown>): string {
  const raw = a.id ?? a.workspaceId ?? a.workspace;
  if (raw === undefined || raw === null || String(raw).length === 0) {
    throw new Error(
      'workspace id is required (pass args.workspaceId, e.g. "smoke")',
    );
  }
  return encodeURIComponent(String(raw));
}

function qs(params: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length > 0 ? `?${parts.join('&')}` : '';
}

const OPERATION_MAP: Record<string, OperationDef> = {
  'health.check': { method: 'GET', path: () => '/v1/health' },
  'discovery.get': { method: 'GET', path: () => '/.well-known/workbench-host' },
  'status.get': { method: 'GET', path: () => '/v1/status' },

  'workspaces.list': { method: 'GET', path: () => '/v1/workspaces' },
  'workspaces.get': { method: 'GET', path: (a) => `/v1/workspaces/${wsId(a)}` },
  'workspaces.create': { method: 'POST', path: () => '/v1/workspaces' },
  'workspaces.delete': { method: 'DELETE', path: (a) => `/v1/workspaces/${wsId(a)}` },

  'exec.run': { method: 'POST', path: (a) => `/v1/workspaces/${wsId(a)}/exec` },

  'files.list': { method: 'POST', path: (a) => `/v1/workspaces/${wsId(a)}/files/list` },
  'files.read': {
    method: 'GET',
    path: (a) => `/v1/workspaces/${wsId(a)}/files${qs({ path: a.path, encoding: a.encoding })}`,
  },
  'files.write': { method: 'POST', path: (a) => `/v1/workspaces/${wsId(a)}/files` },
  'files.delete': {
    method: 'DELETE',
    path: (a) => `/v1/workspaces/${wsId(a)}/files${qs({ path: a.path, recursive: a.recursive })}`,
  },
  'files.mkdir': { method: 'POST', path: (a) => `/v1/workspaces/${wsId(a)}/files/mkdir` },

  'serve.start': { method: 'POST', path: (a) => `/v1/workspaces/${wsId(a)}/serve` },
  'serve.list': { method: 'GET', path: (a) => `/v1/workspaces/${wsId(a)}/serve` },
  'serve.get': {
    method: 'GET',
    path: (a) =>
      `/v1/workspaces/${wsId(a)}/serve/${encodeURIComponent(String(a.serveId ?? ''))}`,
  },
  'serve.stop': {
    method: 'DELETE',
    path: (a) =>
      `/v1/workspaces/${wsId(a)}/serve/${encodeURIComponent(String(a.serveId ?? ''))}`,
  },
  'serve.stopAll': { method: 'DELETE', path: (a) => `/v1/workspaces/${wsId(a)}/serve` },

  'audit.list': {
    method: 'GET',
    path: (a) =>
      `/v1/audit${qs({
        since: a.since,
        until: a.until,
        workspaceId: a.workspaceId,
        op: a.op,
        tokenId: a.tokenId,
        source: a.source,
        limit: a.limit,
      })}`,
  },

  'tokens.list': { method: 'GET', path: () => '/v1/tokens' },
  'tokens.create': { method: 'POST', path: () => '/v1/tokens' },
  'tokens.revoke': {
    method: 'DELETE',
    path: (a) => `/v1/tokens/${encodeURIComponent(String(a.tokenId ?? ''))}`,
  },

  'peers.list': { method: 'GET', path: () => '/v1/peers' },
  'peers.invite': { method: 'POST', path: () => '/v1/peers/invitations' },
  'peers.accept': {
    method: 'POST',
    path: (a) => `/v1/peers/${encodeURIComponent(String(a.peerId ?? ''))}/accept`,
  },
  'peers.reject': {
    method: 'POST',
    path: (a) => `/v1/peers/${encodeURIComponent(String(a.peerId ?? ''))}/reject`,
  },
  'peers.revoke': {
    method: 'DELETE',
    path: (a) => `/v1/peers/${encodeURIComponent(String(a.peerId ?? ''))}`,
  },
};

export function listOperations(): string[] {
  return Object.keys(OPERATION_MAP);
}

/**
 * Provisioner-specific operations. Consulted when service.kind ===
 * 'provisioner'; the host OPERATION_MAP is consulted for every other kind.
 */
function instId(a: Record<string, unknown>): string {
  const raw = a.instanceId ?? a.id;
  if (raw === undefined || raw === null || String(raw).length === 0) {
    throw new Error('instance id is required (pass args.instanceId or args.id)');
  }
  return encodeURIComponent(String(raw));
}

const PROVISIONER_OPERATION_MAP: Record<string, OperationDef> = {
  provisionInstance: { method: 'POST', path: () => '/v1/instances' },
  listInstances: { method: 'GET', path: () => '/v1/instances' },
  getInstance: {
    method: 'GET',
    path: (a) => `/v1/instances/${instId(a)}`,
  },
  destroyInstance: {
    method: 'DELETE',
    path: (a) => `/v1/instances/${instId(a)}`,
  },
  listImages: { method: 'GET', path: () => '/v1/images' },
  execInstance: {
    method: 'POST',
    path: (a) => `/v1/instances/${instId(a)}/exec`,
  },
  startInstance: {
    method: 'POST',
    path: (a) => `/v1/instances/${instId(a)}/start`,
  },
  stopInstance: {
    method: 'POST',
    path: (a) => `/v1/instances/${instId(a)}/stop`,
  },
  suspendInstance: {
    method: 'POST',
    path: (a) => `/v1/instances/${instId(a)}/suspend`,
  },
  resumeInstance: {
    method: 'POST',
    path: (a) => `/v1/instances/${instId(a)}/resume`,
  },
  snapshotInstance: {
    method: 'POST',
    path: (a) => `/v1/instances/${instId(a)}/snapshot`,
  },
  restoreInstance: {
    method: 'POST',
    path: (a) => `/v1/instances/${instId(a)}/restore`,
  },
};

export function listProvisionerOperations(): string[] {
  return Object.keys(PROVISIONER_OPERATION_MAP);
}

export function isProvisionerOperation(op: string): boolean {
  return Object.prototype.hasOwnProperty.call(PROVISIONER_OPERATION_MAP, op);
}

/**
 * Operations whose URL path embeds a workspace id. Calling one of these
 * without a workspace id would produce an empty path segment
 * (`/v1/workspaces//exec`) and a confusing 404 from the host, so callService
 * rejects them up front instead.
 */
export const WORKSPACE_SCOPED_OPERATIONS: ReadonlySet<string> = new Set([
  'workspaces.get',
  'workspaces.delete',
  'exec.run',
  'files.list',
  'files.read',
  'files.write',
  'files.delete',
  'files.mkdir',
  'serve.start',
  'serve.list',
  'serve.get',
  'serve.stop',
  'serve.stopAll',
]);

export function requiresWorkspace(operation: string): boolean {
  return WORKSPACE_SCOPED_OPERATIONS.has(operation);
}

/**
 * Short scope names a host may advertise in its discovery document, mapped to
 * the dotted operation names this client understands. Hosts are allowed to
 * advertise either form; normalizeCapabilities() expands the short form.
 */
export const SCOPE_TO_OPERATIONS: Record<string, string[]> = {
  exec: ['exec.run'],
  'fs:read': ['files.read'],
  'fs:write': ['files.write', 'files.delete', 'files.mkdir'],
  'fs:list': ['files.list'],
  // Bare "fs" (as advertised by older hosts / status.sh) expands to the full
  // files.* set so the callService gate accepts files.read/write/list.
  fs: ['files.read', 'files.write', 'files.delete', 'files.mkdir', 'files.list'],
  serve: ['serve.start', 'serve.list', 'serve.get', 'serve.stop', 'serve.stopAll'],
  peers: [
    'peers.list',
    'peers.invite',
    'peers.accept',
    'peers.reject',
    'peers.revoke',
  ],
};

export function isKnownOperation(op: string): boolean {
  return Object.prototype.hasOwnProperty.call(OPERATION_MAP, op);
}

/**
 * Expand short scope names (e.g. "exec", "fs:read") to the dotted operation
 * names this client uses. Already-dotted names are passed through unchanged.
 * Unknown names are passed through as-is so the UI can still show what the
 * host advertised. Duplicates are removed, order is preserved.
 */
export function normalizeCapabilities(raw: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (name: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    out.push(name);
  };
  for (const entry of raw) {
    if (typeof entry !== 'string' || entry.length === 0) continue;
    const expanded = SCOPE_TO_OPERATIONS[entry];
    if (expanded) {
      for (const op of expanded) push(op);
    } else {
      push(entry);
    }
  }
  return out;
}

export interface DiscoverResult {
  ok: boolean;
  data?: {
    version?: string;
    protocolVersion?: string;
    id?: string;
    name?: string;
    owner?: unknown;
    capabilities?: string[];
    rawCapabilities?: string[];
  };
  error?: string;
  corsError?: boolean;
}

/**
 * GET <baseUrl>/.well-known/workbench-host and return the parsed discovery
 * document. Does not require the service to declare 'discovery.get' — this is
 * the bootstrap call used to populate capabilities for a freshly added
 * service. A network failure that looks like a CORS block is flagged with
 * corsError: true so the UI can surface the host's allowOrigins requirement.
 */
export async function discoverService(baseUrl: string): Promise<DiscoverResult> {
  try {
    const base = String(baseUrl || '').replace(/\/+$/, '');
    diag('info', 'discover', `discoverService baseUrl=${base}`);
    if (!base) {
      return { ok: false, error: 'baseUrl is required' };
    }
    if (/^wss?:\/\//i.test(base)) {
      return {
        ok: false,
        error:
          `discoverService needs an HTTP baseUrl, got "${base}". ` +
          `A ws:// or wss:// endpoint cannot be probed over HTTP — pass ` +
          `the host's http:// baseUrl (e.g. http://<ip>:<port>).`,
      };
    }
    // NOTE: the provisioner's register.sh / status.sh now emit endpoint.baseUrl
    // (http://<ip>:<port>) alongside endpoint.wss so discovery has something
    // to GET. If a service record still carries only a ws:// baseUrl, the
    // provisioner record is stale — re-provision or re-run status reconcile.
    const url = base + '/.well-known/workbench-host';
    diag('info', 'discover', `FETCH GET ${url}`);
    let res: Response;
    try {
      res = await fetch(url, { method: 'GET' });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      diag('error', 'discover', `FETCH FAILED ${url}: ${msg}`, {
        name: e instanceof Error ? e.name : undefined,
      });
      const looksLikeCors = /failed to fetch|networkerror|load failed/i.test(msg);
      return {
        ok: false,
        error: looksLikeCors
          ? `Could not reach ${url} (blocked by CORS or host unreachable). ` +
            `Add this page's origin to the host's allowOrigins setting.`
          : msg,
        corsError: looksLikeCors,
      };
    }
    const text = await res.text();
    diag('info', 'discover', `RESPONSE ${url} -> ${res.status} (${text.length} bytes)`, {
      status: res.status,
      body: text.slice(0, 500),
    });
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      /* keep text */
    }
    if (!res.ok) {
      return {
        ok: false,
        error: `HTTP ${res.status}: ${typeof parsed === 'string' ? parsed : JSON.stringify(parsed)}`,
      };
    }
    const doc = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
    const rawCapabilities = Array.isArray(doc.capabilities)
      ? doc.capabilities.filter((c): c is string => typeof c === 'string')
      : [];
    const capabilities = normalizeCapabilities(rawCapabilities);
    diag('info', 'discover', `discovered ${url}`, {
      id: doc.id,
      name: doc.name,
      rawCapabilities,
      capabilities,
    });
    return {
      ok: true,
      data: {
        version: typeof doc.version === 'string' ? doc.version : undefined,
        protocolVersion:
          typeof doc.protocolVersion === 'string' ? doc.protocolVersion : undefined,
        id: typeof doc.id === 'string' ? doc.id : undefined,
        name: typeof doc.name === 'string' ? doc.name : undefined,
        owner: doc.owner,
        capabilities,
        rawCapabilities,
      },
    };
  } catch (e) {
    diag('error', 'discover', `discoverService threw: ${e instanceof Error ? e.message : String(e)}`);
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

async function resolveToken(service: Service): Promise<string | null> {
  diag('debug', 'token', `resolveToken service=${service.id} tokenRef=${service.tokenRef}`);
  try {
    const store = (globalThis as any).__tokenStore;
    if (store) {
      if (typeof store.get === 'function') {
        const t = store.get(service.tokenRef);
        if (typeof t === 'string' && t.length > 0) {
          diag('debug', 'token', `found in __tokenStore.get(${service.tokenRef})`);
          return t;
        }
      }
      if (typeof store.getToken === 'function') {
        const t = store.getToken(service.tokenRef);
        if (typeof t === 'string' && t.length > 0) {
          diag('debug', 'token', `found in __tokenStore.getToken(${service.tokenRef})`);
          return t;
        }
      }
      if (store.tokens && typeof store.tokens === 'object') {
        const t = store.tokens[service.tokenRef];
        if (typeof t === 'string' && t.length > 0) {
          diag('debug', 'token', `found in __tokenStore.tokens[${service.tokenRef}]`);
          return t;
        }
      }
    }
  } catch (e) {
    diag('warn', 'token', `__tokenStore lookup threw: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    const { getSettings } = await import('../shared/settings');
    const settings = await getSettings();
    const t = settings.serviceTokens?.[service.id];
    if (typeof t === 'string' && t.length > 0) {
      diag('debug', 'token', `found in settings.serviceTokens[${service.id}]`);
      return t;
    }
    diag(
      'warn',
      'token',
      `NO TOKEN for service=${service.id} (settings.serviceTokens keys: ${Object.keys(settings.serviceTokens ?? {}).join(',') || 'none'})`,
    );
  } catch (e) {
    diag('warn', 'token', `settings lookup threw: ${e instanceof Error ? e.message : String(e)}`);
  }
  return null;
}

async function callServiceWss(
  id: string,
  service: Service,
  operation: string,
  op: OperationDef,
  args: Record<string, unknown>,
  token: string | null,
): Promise<CallServiceResult> {
  const base = service.baseUrl.replace(/\/+$/, '');
  let urlPath: string;
  try {
    urlPath = op.path(args);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const body = op.method !== 'GET' && op.method !== 'DELETE' ? args ?? {} : undefined;
  const traceStarted = Date.now();
  diag('info', 'wss', `openWss ${base} for ${operation}`, { hadToken: !!token });
  try {
    const { openWss } = await import('./wss');
    const client = await openWss(base, token ?? '');
    diag('info', 'wss', `openWss connected ${base}`);
    const res = await client.call(op.method, urlPath, headers, body);
    diag('info', 'wss', `wss call ${op.method} ${urlPath} -> ${res.status}`, {
      body: res.body?.slice?.(0, 500),
    });
    let parsed: unknown = res.body;
    try {
      parsed = res.body ? JSON.parse(res.body) : null;
    } catch {
      /* keep text */
    }
    pushTrace({
      ts: Date.now(),
      serviceId: id,
      operation,
      method: op.method,
      url: base + urlPath,
      requestBody: body,
      httpStatus: res.status,
      responseBody: parsed,
      durationMs: Date.now() - traceStarted,
      hadToken: !!token,
    });
    if (res.status < 200 || res.status >= 300) {
      const detail =
        parsed && typeof parsed === 'object'
          ? (parsed as Record<string, unknown>).detail ??
            (parsed as Record<string, unknown>).error
          : undefined;
      return {
        ok: false,
        error: `HTTP ${res.status}${detail ? ` (${String(detail)})` : ''}: ${res.body}`,
        data: parsed,
      };
    }
    await serviceRegistry.update(id, { status: 'reachable', lastSeenAt: Date.now() });
    return { ok: true, data: parsed };
  } catch (e) {
    diag('error', 'wss', `wss call failed ${op.method} ${urlPath}: ${e instanceof Error ? e.message : String(e)}`, {
      stack: e instanceof Error ? e.stack : undefined,
    });
    pushTrace({
      ts: Date.now(),
      serviceId: id,
      operation,
      method: op.method,
      url: base + urlPath,
      requestBody: body,
      error: e instanceof Error ? e.message : String(e),
      durationMs: Date.now() - traceStarted,
      hadToken: !!token,
    });
    try {
      await serviceRegistry.update(id, { status: 'unreachable' });
    } catch {
      /* ignore */
    }
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function interpolatePath(
  path: string,
  args: Record<string, unknown>,
): string {
  return path.replace(/\{([A-Za-z_$][A-Za-z0-9_$]*)\}/g, (_m, name: string) => {
    const v = args[name];
    return v === undefined || v === null ? '' : encodeURIComponent(String(v));
  });
}

async function dispatchCustom(
  id: string,
  service: Service,
  operation: string,
  opDef: CustomOperation,
  args: Record<string, unknown>,
  token: string | null,
): Promise<CallServiceResult> {
  const base = service.baseUrl.replace(/\/+$/, '');
  const path = interpolatePath(opDef.path || '/', args);
  let url = base + (path.startsWith('/') ? path : '/' + path);
  if (Array.isArray(opDef.query) && opDef.query.length > 0) {
    const parts: string[] = [];
    for (const name of opDef.query) {
      const v = args[name];
      if (v === undefined || v === null) continue;
      parts.push(`${encodeURIComponent(name)}=${encodeURIComponent(String(v))}`);
    }
    if (parts.length > 0) {
      url += (url.includes('?') ? '&' : '?') + parts.join('&');
    }
  }
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers['authorization'] = `Bearer ${token}`;
  const method = opDef.method;
  let body: string | undefined;
  if (opDef.op) {
    // RPC-style: inject { op: "<name>", ...args } into the body. The op name
    // is the declared op, not the operation key, so a service can expose
    // several operations that share one RPC verb.
    body = JSON.stringify({ op: opDef.op, ...args });
  } else if (method === 'POST' || method === 'PUT') {
    if (opDef.bodyFrom && args[opDef.bodyFrom] !== undefined) {
      body = JSON.stringify(args[opDef.bodyFrom]);
    } else {
      body = JSON.stringify(args ?? {});
    }
  }
  const init: RequestInit = { method, headers };
  if (body !== undefined) init.body = body;
  const traceStarted = Date.now();
  diag('info', 'custom', `FETCH ${method} ${url}`, {
    op: opDef.op,
    hadToken: !!token,
    body,
  });
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (fetchErr) {
    const msg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
    diag('error', 'custom', `FETCH FAILED ${method} ${url}: ${msg}`);
    pushTrace({
      ts: Date.now(),
      serviceId: id,
      operation,
      method,
      url,
      requestBody: body,
      error: msg,
      durationMs: Date.now() - traceStarted,
      hadToken: !!token,
    });
    try {
      await serviceRegistry.update(id, { status: 'unreachable' });
    } catch {
      /* ignore */
    }
    return { ok: false, error: msg };
  }
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    /* keep text */
  }
  pushTrace({
    ts: Date.now(),
    serviceId: id,
    operation,
    method,
    url,
    requestBody: body,
    httpStatus: res.status,
    responseBody: parsed,
    durationMs: Date.now() - traceStarted,
    hadToken: !!token,
  });
  if (res.status < 200 || res.status >= 300) {
    const detail =
      parsed && typeof parsed === 'object'
        ? (parsed as Record<string, unknown>).detail ??
          (parsed as Record<string, unknown>).error
        : undefined;
    const bodyText = typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
    return {
      ok: false,
      error: `HTTP ${res.status}${detail ? ` (${String(detail)})` : ''}: ${bodyText}`,
      data: parsed,
    };
  }
  await serviceRegistry.update(id, { status: 'reachable', lastSeenAt: Date.now() });
  return { ok: true, data: parsed };
}

export async function callService(
  id: string,
  operation: string,
  args: Record<string, unknown> = {},
): Promise<CallServiceResult> {
  try {
    if (typeof id !== 'string' || id.length === 0) {
      return { ok: false, error: 'service id is required' };
    }
    const service = await serviceRegistry.get(id);
    if (!service) {
      diag('error', 'call', `service not found: ${id}`);
      return { ok: false, error: 'service not found: ' + id };
    }
    // eslint-disable-next-line no-console
    console.debug('[aiwb:call] callService', id, operation, {
      kind: service.kind,
      baseUrl: service.baseUrl,
      capabilities: service.capabilities,
      tokenRef: service.tokenRef,
      args,
    });
    diag('info', 'call', `callService(${id}, ${operation})`, {
      service: {
        id: service.id,
        kind: service.kind,
        baseUrl: service.baseUrl,
        capabilities: service.capabilities,
        tokenRef: service.tokenRef,
        status: service.status,
      },
      args,
    });
    if ((service.kind as string) === 'custom') {
      const opDef = service.operations?.[operation];
      if (!opDef) {
        const known = Object.keys(service.operations ?? {}).join(', ') || '(none)';
        return {
          ok: false,
          error:
            `unknown custom operation: ${operation} (declared: ${known}). ` +
            'Custom services only accept operations declared in their ' +
            'operations map — call listServiceKinds() for the shape, or ' +
            're-register the service with the operation added.',
        };
      }
      const token = await resolveToken(service);
      if (service.tokenRef && !token) {
        diag('error', 'call', `service '${id}' requires a token but none is stored`, {
          serviceId: id,
          tokenRef: service.tokenRef,
          operation,
        });
        return {
          ok: false,
          error: `service '${id}' requires a token (tokenRef '${service.tokenRef}') but none is stored`,
        };
      }
      return dispatchCustom(id, service, operation, opDef, args, token);
    }
    const isProvisioner = service.kind === 'provisioner';
    const op = isProvisioner
      ? PROVISIONER_OPERATION_MAP[operation]
      : OPERATION_MAP[operation];
    if (!op) {
      if (isProvisioner) {
        if (Object.prototype.hasOwnProperty.call(OPERATION_MAP, operation)) {
          return {
            ok: false,
            error: `operation not valid for service kind: '${operation}' is a host operation, but service '${id}' is a provisioner`,
          };
        }
        return {
          ok: false,
          error: `unknown operation: ${operation} (provisioner operations: ${listProvisionerOperations().join(', ')})`,
        };
      }
      if (Object.prototype.hasOwnProperty.call(PROVISIONER_OPERATION_MAP, operation)) {
        return {
          ok: false,
          error: `operation not valid for service kind: '${operation}' is a provisioner operation, but service '${id}' is kind '${service.kind}'`,
        };
      }
      return {
        ok: false,
        error: `unknown operation: ${operation} (known: ${listOperations().join(', ')})`,
      };
    }
    if (
      service.kind === 'provisioner' ||
      service.kind === 'provisioned-host'
    ) {
      // Provisioner caps are short verbs ('provision','exec','fs') and the
      // operation ids are different — exact string match doesn't work. Skip.
      // (Custom services never reach this point: they are dispatched above
      // via dispatchCustom, before the OPERATION_MAP lookup.)
    } else if (!service.capabilities.includes(operation)) {
      // provisioned-host services are gated here: their capabilities are
      // normalized to dotted operation names at registration time (see
      // provisionHost in src/ai/tools.ts), so an exact match is correct.
      diag('error', 'call', `capability gate rejected ${operation} on ${id}`, {
        declared: service.capabilities,
        requested: operation,
      });
      return {
        ok: false,
        error:
          `service '${id}' does not declare capability '${operation}' — ` +
          'click Discover on the service in the Services drawer to refresh ' +
          'its capabilities from the host, then retry.',
      };
    }
    if (requiresWorkspace(operation)) {
      const ws = args.id ?? args.workspaceId ?? args.workspace;
      if (ws === undefined || ws === null || String(ws).length === 0) {
        diag('error', 'call', `workspace id missing for ${operation} on ${id}`, { args });
        return {
          ok: false,
          error:
            `operation '${operation}' requires a workspace id — pass ` +
            'args.workspaceId (e.g. "smoke"). List them with workspaces.list ' +
            'if the service declares it.',
        };
      }
    }
    if (
      (operation === 'exec.run' || operation === 'serve.start') &&
      typeof args.command === 'string' &&
      /\s/.test(args.command.trim())
    ) {
      return {
        ok: false,
        error:
          `'${operation}' takes command as the executable ONLY (shell:false). ` +
          `Got command "${args.command}" containing whitespace — split it: ` +
          `{ command: "echo", args: ["hello", "world"] }. For shell features ` +
          `use { command: "sh", args: ["-c", "..."] }.`,
      };
    }
    if (operation === 'serve.start' && args.port !== undefined && args.port !== null) {
      // The host always assigns the port and passes it as $PORT; a
      // caller-supplied port is ignored. Warn so the caller knows the
      // server must bind $PORT, not the literal port they passed.
      // eslint-disable-next-line no-console
      console.warn(
        `[service-call] serve.start: ignoring caller-supplied port=${JSON.stringify(args.port)}; ` +
          `the host assigns the port and passes it as $PORT. The server must bind $PORT.`,
      );
    }
    const token = await resolveToken(service);
    // eslint-disable-next-line no-console
    console.debug('[aiwb:call] token resolved', id, 'hadToken=' + !!token);
    if (service.tokenRef && !token) {
      diag('error', 'call', `service '${id}' requires a token but none is stored`, {
        serviceId: id,
        tokenRef: service.tokenRef,
        operation,
      });
      return {
        ok: false,
        error: `service '${id}' requires a token (tokenRef '${service.tokenRef}') but none is stored`,
      };
    }
    const base = service.baseUrl.replace(/\/+$/, '');
    diag('info', 'call', `callService ${id} ${operation} -> ${base}`, {
      method: op.method,
      args,
      hadToken: !!token,
      kind: service.kind,
      capabilities: service.capabilities,
    });
    // eslint-disable-next-line no-console
    console.debug('[aiwb:call] dispatch', {
      id,
      operation,
      method: op.method,
      base,
      hadToken: !!token,
    });
    if (/^wss?:\/\//i.test(base)) {
      return callServiceWss(id, service, operation, op, args, token);
    }
    // NOTE: a provisioned-host service may carry an HTTP baseUrl (preferred)
    // or a ws:// baseUrl (fallback). The HTTP path is used when baseUrl is
    // http(s)://; the WS path when it is ws(s)://. Discovery always needs an
    // HTTP baseUrl — see discoverService().
    let urlPath: string;
    try {
      urlPath = op.path(args);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    const url = base + urlPath;
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (token) headers['authorization'] = `Bearer ${token}`;

    const init: RequestInit = { method: op.method, headers };
    if (op.method !== 'GET' && op.method !== 'DELETE') {
      init.body = JSON.stringify(args ?? {});
    }

    const traceStarted = Date.now();
    diag('info', 'fetch', `FETCH ${op.method} ${url}`, {
      headers: { ...headers, authorization: token ? 'Bearer <redacted>' : undefined },
      body: init.body,
    });
    let res: Response;
    try {
      res = await fetch(url, init);
    } catch (fetchErr) {
      diag('error', 'fetch', `FETCH FAILED ${op.method} ${url}: ${fetchErr instanceof Error ? fetchErr.message : String(fetchErr)}`, {
        name: fetchErr instanceof Error ? fetchErr.name : undefined,
        stack: fetchErr instanceof Error ? fetchErr.stack : undefined,
      });
      pushTrace({
        ts: Date.now(),
        serviceId: id,
        operation,
        method: op.method,
        url,
        requestBody: op.method !== 'GET' && op.method !== 'DELETE' ? args : undefined,
        error: fetchErr instanceof Error ? fetchErr.message : String(fetchErr),
        durationMs: Date.now() - traceStarted,
        hadToken: !!token,
      });
      throw fetchErr;
    }
    diag('info', 'fetch', `FETCH RESPONSE ${op.method} ${url} -> ${res.status}`, {
      status: res.status,
      statusText: res.statusText,
      contentType: res.headers.get('content-type'),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      /* keep text */
    }
    // eslint-disable-next-line no-console
    console.debug('[aiwb:call] response', {
      id,
      operation,
      status: res.status,
      bodyLen: text.length,
      body: text.slice(0, 500),
    });
    pushTrace({
      ts: Date.now(),
      serviceId: id,
      operation,
      method: op.method,
      url,
      requestBody: op.method !== 'GET' && op.method !== 'DELETE' ? args : undefined,
      httpStatus: res.status,
      responseBody: parsed,
      durationMs: Date.now() - traceStarted,
      hadToken: !!token,
    });
    if (!res.ok) {
      const detail =
        parsed && typeof parsed === 'object'
          ? (parsed as Record<string, unknown>).detail ??
            (parsed as Record<string, unknown>).error
          : undefined;
      const body = typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
      diag('error', 'call', `HTTP ${res.status} for ${operation} on ${id}`, {
        url,
        status: res.status,
        detail,
        body,
        hadToken: !!token,
      });
      let hint = '';
      if (res.status === 504 && operation === 'serve.start') {
        const diag =
          parsed && typeof parsed === 'object'
            ? ((parsed as Record<string, unknown>).diagnostics as
                | Record<string, unknown>
                | undefined)
            : undefined;
        const hardcoded = diag?.hardcodedPort;
        if (typeof hardcoded === 'number') {
          hint =
            ` — args hardcode port ${hardcoded} but the host assigned ` +
            `${String(diag?.port ?? '?')}; the server must bind $PORT ` +
            `(e.g. sh -c 'exec <cmd> --port "$PORT"').`;
        }
      } else if (res.status === 401) {
        hint =
          ' — the host requires a bearer token. Create one with ' +
          '`aiwb-host token create --scopes exec,fs:read --workspace <id>` ' +
          'and set it on this service (Services drawer → Set token).';
      } else if (res.status === 403) {
        hint =
          ' — the token is valid but lacks the required scope for this ' +
          'operation (or the workspace is not visible to it).';
      } else if (res.status === 404) {
        hint =
          ' — check the workspace id exists (`aiwb-host workspace list`) ' +
          'and that the service declares this capability.';
        if (typeof detail === 'string' && /workspace not found/i.test(detail)) {
          hint =
            ' — the workspace does not exist on the host. Create it on the ' +
            'host (e.g. `aiwb-host workspace create <id>`) — a provisioned ' +
            'host does not declare workspaces.create, so it cannot be ' +
            'created via callService.';
        }
      }
      return {
        ok: false,
        error: `HTTP ${res.status}${detail ? ` (${String(detail)})` : ''}: ${body}${hint}`,
        data: parsed,
      };
    }
    await serviceRegistry.update(id, { status: 'reachable', lastSeenAt: Date.now() });
    return { ok: true, data: parsed };
  } catch (e) {
    diag('error', 'call', `callService(${id}, ${operation}) threw: ${e instanceof Error ? e.message : String(e)}`, {
      stack: e instanceof Error ? e.stack : undefined,
    });
    try {
      await serviceRegistry.update(id, { status: 'unreachable' });
    } catch {
      /* ignore */
    }
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Probe a serve URL from the browser's own network context. This is the
 * definitive test for "the host says the server is up but my tab can't reach
 * it": if this fetch fails while the host's own probe succeeded, the host is
 * on a different machine (or bound to loopback on that machine) and the
 * browser cannot reach it via localhost.
 */
export async function probeServeUrl(
  url: string,
): Promise<{ ok: boolean; status?: number; error?: string; durationMs: number }> {
  const started = Date.now();
  try {
    const res = await fetch(url, { method: 'GET' });
    return { ok: res.ok, status: res.status, durationMs: Date.now() - started };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
      durationMs: Date.now() - started,
    };
  }
}

/**
 * Probe a serve URL through the host's own /proxy/<workspaceId>/<serveId>/
 * route. This is the reachability test that works when the host lives on a
 * different machine than the browser tab: the browser talks to the host's
 * baseUrl (which it can already reach, since callService works), and the host
 * forwards to the serve's loopback port on its own machine.
 *
 * Requires the service to declare the 'serve.list' capability (or any serve
 * capability) so we can resolve the serveId from the port, and a token that
 * has the 'serve' or 'fs:read' scope (the proxy route checks those).
 */
export async function probeServeViaProxy(
  serviceId: string,
  workspaceId: string,
  port: number,
  path = '/',
): Promise<{
  ok: boolean;
  status?: number;
  error?: string;
  durationMs: number;
  url?: string;
  serveId?: string;
}> {
  const started = Date.now();
  try {
    const service = await serviceRegistry.get(serviceId);
    if (!service) {
      return { ok: false, error: 'service not found: ' + serviceId, durationMs: Date.now() - started };
    }
    // Resolve the serveId for this port via serve.list.
    const listRes = await callService(serviceId, 'serve.list', { workspaceId });
    if (!listRes.ok) {
      return {
        ok: false,
        error: 'serve.list failed: ' + (listRes.error || 'unknown'),
        durationMs: Date.now() - started,
      };
    }
    const services = (listRes.data as { services?: Array<{ serveId: string; port: number }> })
      ?.services ?? [];
    const match = services.find((s) => Number(s.port) === Number(port));
    if (!match) {
      return {
        ok: false,
        error: `no serve found on port ${port} in workspace ${workspaceId}`,
        durationMs: Date.now() - started,
      };
    }
    const base = service.baseUrl.replace(/\/+$/, '');
    const cleanPath = path.startsWith('/') ? path : '/' + path;
    const url =
      `${base}/proxy/${encodeURIComponent(workspaceId)}/` +
      `${encodeURIComponent(match.serveId)}${cleanPath}`;
    const token = await resolveToken(service);
    const headers: Record<string, string> = {};
    if (token) headers['authorization'] = `Bearer ${token}`;
    const res = await fetch(url, { method: 'GET', headers });
    return {
      ok: res.ok,
      status: res.status,
      url,
      serveId: match.serveId,
      durationMs: Date.now() - started,
    };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
      durationMs: Date.now() - started,
    };
  }
}