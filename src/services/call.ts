import { serviceRegistry } from './registry';
import type { Service } from './types';

export type HostOperation =
  | 'workspaces.list'
  | 'workspaces.get'
  | 'exec.run'
  | 'files.list'
  | 'files.read'
  | 'files.write'
  | 'serve.start'
  | 'serve.stop'
  | 'audit.list';

export interface CallServiceResult {
  ok: boolean;
  data?: unknown;
  error?: string;
}

const OPERATION_MAP: Record<string, { method: string; path: (args: Record<string, unknown>) => string }> = {
  'workspaces.list': { method: 'GET', path: () => '/workspaces' },
  'workspaces.get': {
    method: 'GET',
    path: (a) => `/workspaces/${encodeURIComponent(String(a.id ?? ''))}`,
  },
  'exec.run': { method: 'POST', path: () => '/exec' },
  'files.list': {
    method: 'GET',
    path: (a) => `/files?path=${encodeURIComponent(String(a.path ?? ''))}`,
  },
  'files.read': {
    method: 'GET',
    path: (a) => `/files/read?path=${encodeURIComponent(String(a.path ?? ''))}`,
  },
  'files.write': { method: 'POST', path: () => '/files/write' },
  'serve.start': { method: 'POST', path: () => '/serve/start' },
  'serve.stop': { method: 'POST', path: () => '/serve/stop' },
  'audit.list': { method: 'GET', path: () => '/audit' },
};

export function listOperations(): string[] {
  return Object.keys(OPERATION_MAP);
}

function resolveToken(service: Service): string | null {
  try {
    const store = (globalThis as any).__tokenStore;
    if (!store) return null;
    if (typeof store.get === 'function') {
      const t = store.get(service.tokenRef);
      if (typeof t === 'string' && t.length > 0) return t;
    }
    if (typeof store.getToken === 'function') {
      const t = store.getToken(service.tokenRef);
      if (typeof t === 'string' && t.length > 0) return t;
    }
    if (store.tokens && typeof store.tokens === 'object') {
      const t = store.tokens[service.tokenRef];
      if (typeof t === 'string' && t.length > 0) return t;
    }
  } catch {
    /* ignore */
  }
  return null;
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
      return { ok: false, error: 'service not found: ' + id };
    }
    const op = OPERATION_MAP[operation];
    if (!op) {
      return {
        ok: false,
        error: `unknown operation: ${operation} (known: ${listOperations().join(', ')})`,
      };
    }
    if (!service.capabilities.includes(operation)) {
      return {
        ok: false,
        error: `service '${id}' does not declare capability '${operation}'`,
      };
    }
    if (service.tokenRef && !resolveToken(service)) {
      return {
        ok: false,
        error: `service '${id}' requires a token (tokenRef '${service.tokenRef}') but none is stored`,
      };
    }
    const base = service.baseUrl.replace(/\/+$/, '');
    const url = base + op.path(args);
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    const token = resolveToken(service);
    if (token) headers['authorization'] = `Bearer ${token}`;

    const init: RequestInit = { method: op.method, headers };
    if (op.method !== 'GET') {
      init.body = JSON.stringify(args ?? {});
    }

    const res = await fetch(url, init);
    const text = await res.text();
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
        data: parsed,
      };
    }
    await serviceRegistry.update(id, { status: 'reachable', lastSeenAt: Date.now() });
    return { ok: true, data: parsed };
  } catch (e) {
    try {
      await serviceRegistry.update(id, { status: 'unreachable' });
    } catch {
      /* ignore */
    }
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}