import { getDb } from '../shared/idb';
import type { Service } from './types';

export async function register(service: Service): Promise<void> {
  // eslint-disable-next-line no-console
  console.debug('[aiwb:registry] register', service.id, service.kind, service.baseUrl, service.capabilities);
  const db = await getDb();
  await db.put('services', service);
}

export async function list(): Promise<Service[]> {
  const db = await getDb();
  const all = await db.getAll('services');
  return all.sort((a, b) => a.name.localeCompare(b.name));
}

export async function get(id: string): Promise<Service | null> {
  if (!id) return null;
  const db = await getDb();
  const found = await db.get('services', id);
  return found ?? null;
}

export async function update(
  id: string,
  patch: Partial<Service>,
): Promise<Service> {
  const db = await getDb();
  const existing = await db.get('services', id);
  if (!existing) {
    throw new Error(`service not found: ${id}`);
  }
  const merged: Service = { ...existing, ...patch, id };
  await db.put('services', merged);
  return merged;
}

export async function remove(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('services', id);
}

export async function setToken(id: string, token: string): Promise<void> {
  // eslint-disable-next-line no-console
  console.debug('[aiwb:registry] setToken', id, 'len=' + token.length);
  const service = await get(id);
  if (!service) {
    throw new Error(`service not found: ${id}`);
  }
  const ref = service.tokenRef || `svc:${id}`;
  const store = (globalThis as any).__tokenStore;
  if (store) {
    if (typeof store.set === 'function') {
      store.set(ref, token);
    } else if (typeof store.setToken === 'function') {
      store.setToken(ref, token);
    } else if (store.tokens && typeof store.tokens === 'object') {
      store.tokens[ref] = token;
    }
  }
  const { getSettings, setSettings } = await import('../shared/settings');
  const current = await getSettings();
  const serviceTokens = { ...(current.serviceTokens ?? {}), [id]: token };
  await setSettings({ serviceTokens });
  // eslint-disable-next-line no-console
  console.debug('[aiwb:registry] setToken stored in settings.serviceTokens[' + id + ']');
  if (service.tokenRef !== ref) {
    await update(id, { tokenRef: ref });
  }
}

export async function clearToken(id: string): Promise<void> {
  const service = await get(id);
  if (!service) return;
  const store = (globalThis as any).__tokenStore;
  if (store && service.tokenRef) {
    try {
      if (typeof store.delete === 'function') {
        store.delete(service.tokenRef);
      } else if (typeof store.remove === 'function') {
        store.remove(service.tokenRef);
      } else if (store.tokens && typeof store.tokens === 'object') {
        delete store.tokens[service.tokenRef];
      }
    } catch {
      /* ignore */
    }
  }
  try {
    const { getSettings, setSettings } = await import('../shared/settings');
    const current = await getSettings();
    if (current.serviceTokens && id in current.serviceTokens) {
      const serviceTokens = { ...current.serviceTokens };
      delete serviceTokens[id];
      await setSettings({ serviceTokens });
    }
  } catch {
    /* ignore */
  }
}

export const serviceRegistry = {
  register,
  list,
  get,
  update,
  remove,
  setToken,
  clearToken,
};