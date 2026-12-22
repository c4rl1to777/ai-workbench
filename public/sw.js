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

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try {
    url = new URL(req.url);
  } catch (_e) {
    return;
  }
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
  }
});