import { serviceRegistry } from './registry';
import type { Service, ServiceKind, ServiceOwner } from './types';
import { getSettings, setSettings } from '../shared/settings';
import { normalizeCapabilities } from './call';

export interface WellKnown {
  name?: string;
  description?: string;
  kind?: ServiceKind;
  owner?: ServiceOwner;
  capabilities?: string[];
  rawCapabilities?: string[];
  protocolVersion?: string;
  tokenRequired?: boolean;
}

export interface InstallServiceInput {
  url: string;
  token?: string;
  id?: string;
  name?: string;
}

export interface InstallServiceResult {
  ok: boolean;
  service?: Service;
  error?: string;
}

function normalizeBaseUrl(url: string): string {
  let u = url.trim();
  if (!/^https?:\/\//i.test(u)) {
    u = 'https://' + u;
  }
  // strip trailing slashes
  u = u.replace(/\/+$/, '');
  return u;
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'service';
}

export async function fetchWellKnown(baseUrl: string): Promise<WellKnown> {
  const base = baseUrl.replace(/\/+$/, '');
  const url = `${base}/.well-known/workbench-host`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`well-known fetch failed: ${res.status} ${res.statusText}`);
  }
  const data = (await res.json()) as WellKnown;
  if (!data || typeof data !== 'object') {
    throw new Error('well-known response is not a JSON object');
  }
  // Hosts advertise short scope names ("exec", "fs:read", ...). Expand them
  // to the dotted operation names this client understands, keeping the raw
  // list on the returned object for display.
  const raw = Array.isArray(data.capabilities) ? data.capabilities : [];
  return {
    ...data,
    capabilities: normalizeCapabilities(raw),
    rawCapabilities: raw,
  } as WellKnown;
}

export async function installService(
  input: InstallServiceInput,
): Promise<InstallServiceResult> {
  try {
    if (!input || typeof input.url !== 'string' || input.url.trim().length === 0) {
      return { ok: false, error: 'url is required' };
    }
    const baseUrl = normalizeBaseUrl(input.url);
    const wk = await fetchWellKnown(baseUrl);

    const id = input.id || slugify(baseUrl);
    const name = input.name || wk.name || id;
    const description = wk.description || '';
    const kind: ServiceKind = wk.kind || 'host';
    const owner: ServiceOwner = wk.owner || 'third-party';
    const capabilities = Array.isArray(wk.capabilities) ? wk.capabilities : [];
    const protocolVersion = wk.protocolVersion;

    const tokenRef = `service:${id}:token`;
    if (input.token) {
      const current = await getSettings();
      const serviceTokens = {
        ...(current.serviceTokens ?? {}),
        [id]: input.token,
      };
      await setSettings({ serviceTokens });
    }

    const existing = await serviceRegistry.get(id);
    const now = Date.now();
    const service: Service = {
      id,
      name,
      description,
      kind,
      baseUrl,
      owner,
      capabilities,
      protocolVersion,
      addedAt: existing?.addedAt ?? now,
      lastSeenAt: now,
      status: 'reachable',
      tokenRef,
    };

    await serviceRegistry.register(service);
    return { ok: true, service };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export interface ProvisionerWellKnown {
  protocolVersion?: string;
  id?: string;
  name?: string;
  description?: string;
  owner?: unknown;
  capabilities?: string[];
}

export interface ProvisionerInstallInput {
  url: string;
  token?: string;
  id?: string;
  name?: string;
}

export interface ProvisionerInstallResult {
  ok: boolean;
  service?: Service;
  error?: string;
}

/**
 * GET <url>/.well-known/provisioner with Authorization: Bearer <token> and
 * register the provisioner as a Service of kind 'provisioner'. The token is
 * stored in settings under serviceTokens[<id>] (same pattern as
 * installService) and referenced by the Service's tokenRef.
 */
export async function provisionerInstall(
  input: ProvisionerInstallInput,
): Promise<ProvisionerInstallResult> {
  try {
    if (!input || typeof input.url !== 'string' || input.url.trim().length === 0) {
      return { ok: false, error: 'url is required' };
    }
    const baseUrl = normalizeBaseUrl(input.url);
    const url = `${baseUrl}/.well-known/provisioner`;
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (input.token) headers['authorization'] = `Bearer ${input.token}`;
    const res = await fetch(url, { method: 'GET', headers });
    if (!res.ok) {
      return {
        ok: false,
        error: `provisioner well-known fetch failed: ${res.status} ${res.statusText}`,
      };
    }
    const doc = (await res.json()) as ProvisionerWellKnown;
    if (!doc || typeof doc !== 'object') {
      return { ok: false, error: 'provisioner well-known is not a JSON object' };
    }
    const caps = Array.isArray(doc.capabilities)
      ? doc.capabilities.filter((c): c is string => typeof c === 'string')
      : [];
    if (!caps.includes('provision')) {
      return {
        ok: false,
        error: `provisioner does not advertise the 'provision' capability (got: ${caps.join(', ') || 'none'})`,
      };
    }
    const id = input.id || (doc.id ? slugify(doc.id) : slugify(baseUrl));
    const name = input.name || doc.name || id;
    const description = doc.description || '';
    const tokenRef = `service:${id}:token`;
    if (input.token) {
      const current = await getSettings();
      const serviceTokens = {
        ...(current.serviceTokens ?? {}),
        [id]: input.token,
      };
      await setSettings({ serviceTokens });
    }
    const existing = await serviceRegistry.get(id);
    const now = Date.now();
    const service: Service = {
      id,
      name,
      description,
      kind: 'provisioner',
      baseUrl,
      owner: 'third-party',
      capabilities: caps,
      protocolVersion: doc.protocolVersion,
      addedAt: existing?.addedAt ?? now,
      lastSeenAt: now,
      status: 'reachable',
      tokenRef,
    };
    await serviceRegistry.register(service);
    return { ok: true, service };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function getServiceToken(service: Service): Promise<string | null> {
  try {
    const settings = await getSettings();
    const v = settings.serviceTokens?.[service.id];
    return typeof v === 'string' && v.length > 0 ? v : null;
  } catch {
    return null;
  }
}

export async function checkService(service: Service): Promise<Service> {
  try {
    if (service.kind === 'provisioner') {
      // Provisioners expose /.well-known/provisioner (not the host
      // /.well-known/workbench-host) and require auth on /v1/health.
      // Reachability is signalled by the well-known responding at all.
      const base = service.baseUrl.replace(/\/+$/, '');
      const headers: Record<string, string> = { Accept: 'application/json' };
      const token = await getServiceToken(service);
      if (token) headers['authorization'] = `Bearer ${token}`;
      const res = await fetch(`${base}/.well-known/provisioner`, {
        method: 'GET',
        headers,
      });
      if (!res.ok) {
        throw new Error(`provisioner well-known fetch failed: ${res.status}`);
      }
      const doc = (await res.json()) as ProvisionerWellKnown;
      const caps = Array.isArray(doc.capabilities)
        ? doc.capabilities.filter((c): c is string => typeof c === 'string')
        : service.capabilities;
      return serviceRegistry.update(service.id, {
        status: 'reachable',
        lastSeenAt: Date.now(),
        capabilities: caps,
        protocolVersion: doc.protocolVersion ?? service.protocolVersion,
      });
    }
    const wk = await fetchWellKnown(service.baseUrl);
    const updated = await serviceRegistry.update(service.id, {
      status: 'reachable',
      lastSeenAt: Date.now(),
      capabilities: Array.isArray(wk.capabilities)
        ? wk.capabilities
        : service.capabilities,
      protocolVersion: wk.protocolVersion ?? service.protocolVersion,
    });
    return updated;
  } catch {
    return serviceRegistry.update(service.id, {
      status: 'unreachable',
    });
  }
}