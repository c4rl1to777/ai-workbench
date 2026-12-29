import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('./registry', () => {
  const services = new Map<string, any>();
  const api = {
    register: vi.fn(async (s: any) => {
      services.set(s.id, s);
    }),
    get: vi.fn(async (id: string) => services.get(id) ?? null),
    list: vi.fn(async () => Array.from(services.values())),
    update: vi.fn(async (id: string, patch: any) => {
      const existing = services.get(id);
      if (!existing) throw new Error(`service not found: ${id}`);
      const merged = { ...existing, ...patch, id };
      services.set(id, merged);
      return merged;
    }),
    remove: vi.fn(async (id: string) => {
      services.delete(id);
    }),
    setToken: vi.fn(async () => {}),
    clearToken: vi.fn(async () => {}),
  };
  return { ...api, serviceRegistry: api };
});

vi.mock('../shared/settings', () => ({
  getSetting: vi.fn(async () => undefined),
  setSetting: vi.fn(async () => {}),
  getSettings: vi.fn(async () => ({ serviceTokens: {} })),
  setSettings: vi.fn(async () => {}),
  clearSettings: vi.fn(async () => {}),
  DEFAULT_SETTINGS: {},
}));

import { callService } from './call';
import { serviceRegistry } from './registry';
import {
  isServicePermission,
  servicePermissionId,
} from '../sandbox/manifest';

describe('isServicePermission / servicePermissionId', () => {
  it('recognises net:service:<id>', () => {
    expect(isServicePermission('net:service:host')).toBe(true);
    expect(servicePermissionId('net:service:host')).toBe('host');
  });

  it('rejects other permissions', () => {
    expect(isServicePermission('net:fetch')).toBe(false);
    expect(isServicePermission('opfs:read')).toBe(false);
    expect(servicePermissionId('net:fetch')).toBeNull();
  });

  it('rejects empty service id', () => {
    expect(isServicePermission('net:service:')).toBe(true);
    expect(servicePermissionId('net:service:')).toBeNull();
  });
});

describe('callService capability gating', () => {
  const fetchMock = vi.fn();

  beforeEach(async () => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    await serviceRegistry.register({
      id: 'host',
      name: 'Host',
      description: 'test host',
      kind: 'host',
      baseUrl: 'http://localhost:7777',
      owner: 'self',
      capabilities: ['workspaces.list', 'exec.run'],
      addedAt: Date.now(),
      status: 'unchecked',
      tokenRef: '',
    });
  });

  it('rejects an undeclared operation before any fetch', async () => {
    const res = await callService('host', 'files.write', {});
    expect(res.ok).toBe(false);
    expect(res.error).toContain('does not declare capability');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a missing token when tokenRef is set', async () => {
    await serviceRegistry.update('host', { tokenRef: 'svc:host' });
    const res = await callService('host', 'workspaces.list', {});
    expect(res.ok).toBe(false);
    expect(res.error).toContain('requires a token');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an unknown operation', async () => {
    const res = await callService('host', 'nope.nope', {});
    expect(res.ok).toBe(false);
    expect(res.error).toContain('unknown operation');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an unknown service', async () => {
    const res = await callService('missing', 'workspaces.list', {});
    expect(res.ok).toBe(false);
    expect(res.error).toContain('service not found');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('callService custom kind', () => {
  const fetchMock = vi.fn();

  beforeEach(async () => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    await serviceRegistry.register({
      id: 'vmd',
      name: 'hauki-vmd',
      description: 'custom rpc service',
      kind: 'custom',
      baseUrl: 'http://localhost:8766',
      owner: 'self',
      capabilities: ['ping', 'getThing'],
      addedAt: Date.now(),
      status: 'unchecked',
      tokenRef: '',
      operations: {
        ping: { method: 'POST', path: '/', op: 'ping' },
        getThing: { method: 'GET', path: '/things/{id}', query: ['verbose'] },
      },
    });
  });

  it('rejects an operation not in the operations map', async () => {
    const res = await callService('vmd', 'nope', {});
    expect(res.ok).toBe(false);
    expect(res.error).toContain('unknown custom operation');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('injects {op, ...args} into the POST body', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const res = await callService('vmd', 'ping', { hello: 'world' });
    expect(res.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://localhost:8766/');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ op: 'ping', hello: 'world' });
  });

  it('interpolates {arg} in the path and appends query params', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ id: 'abc' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const res = await callService('vmd', 'getThing', {
      id: 'abc',
      verbose: true,
    });
    expect(res.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://localhost:8766/things/abc?verbose=true');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
  });

  it('attaches a bearer token when one is stored', async () => {
    const { setSettings } = await import('../shared/settings');
    (setSettings as any).mockResolvedValue(undefined);
    await serviceRegistry.update('vmd', { tokenRef: 'svc:vmd' });
    const { getSettings } = await import('../shared/settings');
    (getSettings as any).mockResolvedValue({ serviceTokens: { vmd: 'tok123' } });
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const res = await callService('vmd', 'ping', {});
    expect(res.ok).toBe(true);
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers.authorization).toBe('Bearer tok123');
  });
});
