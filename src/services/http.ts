import { serviceRegistry } from './registry';
import { getServiceToken } from './discover';
import type { Service } from './types';

export interface CallServiceOptions {
  method?: string;
  path?: string;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface CallServiceResult {
  ok: boolean;
  status?: number;
  data?: unknown;
  error?: string;
}

function joinUrl(base: string, path: string): string {
  if (!path) return base;
  const b = base.replace(/\/+$/, '');
  const p = path.startsWith('/') ? path : '/' + path;
  return b + p;
}

export async function callService(
  serviceId: string,
  opts: CallServiceOptions = {},
): Promise<CallServiceResult> {
  try {
    const service = await serviceRegistry.get(serviceId);
    if (!service) {
      return { ok: false, error: 'service not found: ' + serviceId };
    }
    return await callServiceObject(service, opts);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function callServiceObject(
  service: Service,
  opts: CallServiceOptions = {},
): Promise<CallServiceResult> {
  const method = (opts.method || 'GET').toUpperCase();
  const url = joinUrl(service.baseUrl, opts.path || '');
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(opts.headers || {}),
  };

  const token = await getServiceToken(service);
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  let body: string | undefined;
  if (opts.body !== undefined && method !== 'GET' && method !== 'HEAD') {
    if (typeof opts.body === 'string') {
      body = opts.body;
    } else {
      body = JSON.stringify(opts.body);
      if (!headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
      }
    }
  }

  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? 15000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const signal = opts.signal
    ? anySignal([opts.signal, controller.signal])
    : controller.signal;

  try {
    const res = await fetch(url, { method, headers, body, signal });
    const contentType = res.headers.get('content-type') || '';
    let data: unknown = null;
    if (contentType.includes('application/json')) {
      try {
        data = await res.json();
      } catch {
        data = null;
      }
    } else {
      const text = await res.text();
      data = text;
    }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        data,
        error: `HTTP ${res.status} ${res.statusText}`,
      };
    }
    return { ok: true, status: res.status, data };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

function anySignal(signals: AbortSignal[]): AbortSignal {
  const controller = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      controller.abort();
      return controller.signal;
    }
    s.addEventListener('abort', () => controller.abort(), { once: true });
  }
  return controller.signal;
}

export async function pingService(serviceId: string): Promise<CallServiceResult> {
  return callService(serviceId, { method: 'GET', path: '/.well-known/hauki.json' });
}