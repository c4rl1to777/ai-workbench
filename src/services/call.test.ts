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
