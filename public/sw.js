const SHELL_CACHE = 'aiwb-shell-v1';
const SHELL_PRECACHE = ['/', '/index.html', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(SHELL_CACHE);
        await cache.addAll(SHELL_PRECACHE);
      } catch (_e) {
        // precache is best-effort (dev server may not serve all paths)
      }
      await self.skipWaiting();
    })(),
  );
});

const SANDBOX_PREFIX = '/sandbox/';

// Registered path prefixes: array of { prefix, sandboxId }.
// Default: the built-in '/sandbox/<id>/' form. Clients can register
// additional prefixes via postMessage({ type: 'sandbox:registerPrefix', ... }).
const registeredPrefixes = [];
// Persist registered prefixes across SW restarts (best-effort).
const PREFIX_STORE_KEY = 'aiwb:sw:prefixes';

async function loadPrefixes() {
  try {
    const cache = await caches.open('aiwb-sw-meta');
    const resp = await cache.match(PREFIX_STORE_KEY);
    if (!resp) return;
    const data = await resp.json();
    if (Array.isArray(data)) {
      for (const entry of data) {
        if (entry && entry.prefix && entry.sandboxId) {
          const norm = entry.prefix.endsWith('/')
            ? entry.prefix
            : entry.prefix + '/';
          if (!registeredPrefixes.some((e) => e.prefix === norm)) {
            registeredPrefixes.push({ prefix: norm, sandboxId: entry.sandboxId });
          }
        }
      }
    }
  } catch (_e) {
    // ignore
  }
}

async function savePrefixes() {
  try {
    const cache = await caches.open('aiwb-sw-meta');
    await cache.put(
      PREFIX_STORE_KEY,
      new Response(JSON.stringify(registeredPrefixes), {
        headers: { 'content-type': 'application/json' },
      }),
    );
  } catch (_e) {
    // ignore
  }
}

function parseSandboxRoute(url) {
  for (const entry of registeredPrefixes) {
    if (url.pathname.startsWith(entry.prefix)) {
      const path = '/' + url.pathname.slice(entry.prefix.length);
      return { sandboxId: entry.sandboxId, path };
    }
  }
  if (!url.pathname.startsWith(SANDBOX_PREFIX)) return null;
  const rest = url.pathname.slice(SANDBOX_PREFIX.length);
  const slash = rest.indexOf('/');
  if (slash === -1) {
    return { sandboxId: decodeURIComponent(rest), path: '/' };
  }
  const sandboxId = decodeURIComponent(rest.slice(0, slash));
  const path = '/' + rest.slice(slash + 1);
  return { sandboxId, path };
}

async function handleSandboxFetch(event, route) {
  const req = event.request;
  const clients = await self.clients.matchAll({ includeUncontrolled: true });
  const client = clients.find((c) => c.id === event.clientId) || clients[0];
  if (!client) {
    return new Response('no client available for sandbox bridge', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }
  const channel = new MessageChannel();
  const responsePromise = new Promise((resolve) => {
    let settled = false;
    const finish = (resp) => {
      if (settled) return;
      settled = true;
      resolve(resp);
    };
    channel.port1.onmessage = (ev) => {
      const data = ev.data;
      if (!data) return;
      if (data.type === 'sandbox:response') {
        const headers = new Headers(data.headers || {});
        const body = data.body;
        finish(new Response(body, { status: data.status || 200, headers }));
      } else if (data.type === 'sandbox:error') {
        finish(
          new Response(data.error || 'sandbox error', {
            status: 500,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          }),
        );
      }
    };
    setTimeout(() => {
      finish(
        new Response('sandbox bridge timed out', {
          status: 504,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        }),
      );
    }, 30000);
  });
  client.postMessage(
    {
      type: 'sandbox:fetch',
      sandboxId: route.sandboxId,
      path: route.path,
      method: req.method,
      url: req.url,
      headers: Object.fromEntries(req.headers.entries()),
    },
    [channel.port2],
  );
  return responsePromise;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  let url;
  try {
    url = new URL(req.url);
  } catch (_e) {
    return;
  }
  if (url.origin === self.location.origin) {
    const route = parseSandboxRoute(url);
    if (route) {
      event.respondWith(handleSandboxFetch(event, route));
      return;
    }
  }
  if (req.method !== 'GET') return;
  if (url.origin !== self.location.origin) return; // pass through CORS
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req)
        .then((resp) => {
          if (resp && resp.ok && resp.type === 'basic') {
            const copy = resp.clone();
            caches.open(SHELL_CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return resp;
        })
        .catch(() => caches.match('/index.html').then((r) => r || Response.error()));
    }),
  );
});

const STALE_MS = 60000;
const BUS_CHANNEL = 'aiwb:bus';

function scanStaleTasks() {
  return new Promise((resolve) => {
    let req;
    try {
      req = indexedDB.open('hauki');
    } catch (_e) {
      resolve();
      return;
    }
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
    req.onsuccess = (e) => {
      const db = e.target.result;
      let tx;
      try {
        tx = db.transaction('tasks', 'readwrite');
      } catch (_e) {
        db.close();
        resolve();
        return;
      }
      const store = tx.objectStore('tasks');
      const all = store.getAll();
      all.onerror = () => {
        db.close();
        resolve();
      };
      all.onsuccess = () => {
        const now = Date.now();
        for (const task of all.result) {
          if (task.status === 'running' && now - task.updatedAt > STALE_MS) {
            store.put({ ...task, status: 'interrupted', updatedAt: now });
          } else if (
            task.status === 'claimed' &&
            typeof task.claimedAt === 'number' &&
            now - task.claimedAt > STALE_MS
          ) {
            store.put({
              ...task,
              status: 'pending',
              claimedBy: undefined,
              claimedAt: undefined,
              updatedAt: now,
            });
          }
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    };
  });
}

async function wakeExecutors() {
  try {
    const clients = await self.clients.matchAll({ includeUncontrolled: true });
    for (const client of clients) {
      client.postMessage({ type: 'hauki:wake-executor' });
    }
  } catch (_e) {
    // ignore
  }
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await self.clients.claim();
      await loadPrefixes();
      await scanStaleTasks();
      try {
        if ('periodicSync' in self.registration) {
          await self.registration.periodicSync.register('stale-tasks', {
            minInterval: STALE_MS,
          });
        }
      } catch (_e) {
        // periodicSync may be unavailable or denied
      }
    })(),
  );
});

self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'stale-tasks') {
    event.waitUntil(scanStaleTasks());
  }
});

try {
  const bus = new BroadcastChannel(BUS_CHANNEL);
  bus.onmessage = (msg) => {
    const data = msg.data;
    if (data && data.type === 'task.enqueued') {
      wakeExecutors();
    }
  };
} catch (_e) {
  // BroadcastChannel unavailable
}

self.addEventListener('message', (event) => {
  const data = event.data;
  if (data && data.type === 'sw:ping') {
    const port = event.ports && event.ports[0];
    if (port) {
      port.postMessage({ type: 'sw:pong' });
    } else if (event.source && 'postMessage' in event.source) {
      event.source.postMessage({ type: 'sw:pong' });
    }
  } else if (data && data.type === 'sw:scan') {
    event.waitUntil(scanStaleTasks());
  } else if (data && data.type === 'sandbox:registerPrefix') {
    const prefix = String(data.prefix || '');
    const sandboxId = String(data.sandboxId || '');
    if (prefix && sandboxId) {
      const norm = prefix.endsWith('/') ? prefix : prefix + '/';
      const existing = registeredPrefixes.findIndex(
        (e) => e.prefix === norm,
      );
      if (existing >= 0) {
        registeredPrefixes[existing] = { prefix: norm, sandboxId };
      } else {
        registeredPrefixes.push({ prefix: norm, sandboxId });
      }
      event.waitUntil(savePrefixes());
    }
  } else if (data && data.type === 'sandbox:unregisterPrefix') {
    const prefix = String(data.prefix || '');
    const norm = prefix.endsWith('/') ? prefix : prefix + '/';
    const idx = registeredPrefixes.findIndex((e) => e.prefix === norm);
    if (idx >= 0) {
      registeredPrefixes.splice(idx, 1);
      event.waitUntil(savePrefixes());
    }
  } else if (data && data.type === 'sandbox:listPrefixes') {
    const port = event.ports && event.ports[0];
    if (port) {
      port.postMessage({
        type: 'sandbox:prefixes',
        prefixes: registeredPrefixes.slice(),
      });
    }
  }
});