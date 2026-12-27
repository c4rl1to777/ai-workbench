// WebSocket transport adapter for remote aiwb-host instances.
//
// Speaks the workbench-host JSON frame protocol over a single WebSocket per
// (baseUrl, token) pair. Auth is carried in the Sec-WebSocket-Protocol
// subprotocol header (['bearer', token]) so the token never appears in a URL
// and is never logged.
//
// Frame protocol (JSON text frames):
//   Client -> Server: { id: "req-N", method, path, headers?, body? }
//   Server -> Client: { id: "req-N", status, headers, body }
//   Streaming:        { id, chunk: string, final: false }
//                     { id, final: true }
//                     (chunks are concatenated into the response body)

export interface WssResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface WssCallOptions {
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}

export interface WssClient {
  call(
    method: string,
    path: string,
    headers?: Record<string, string>,
    body?: unknown,
    opts?: { timeoutMs?: number },
  ): Promise<WssResponse>;
  close(): Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const IDLE_CLOSE_MS = 60_000;

interface PendingRequest {
  resolve: (res: WssResponse) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  chunks: string[];
  status?: number;
  headers?: Record<string, string>;
}

interface PoolEntry {
  ws: WebSocket;
  pending: Map<string, PendingRequest>;
  idleTimer: ReturnType<typeof setTimeout> | null;
  closed: boolean;
  openPromise: Promise<void>;
}

const pool = new Map<string, PoolEntry>();
let requestCounter = 0;

function poolKey(baseUrl: string, token: string): string {
  return `${baseUrl}\u0000${token}`;
}

function nextRequestId(): string {
  requestCounter += 1;
  return `req-${requestCounter}`;
}

function clearIdle(entry: PoolEntry): void {
  if (entry.idleTimer !== null) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
}

function armIdle(entry: PoolEntry): void {
  clearIdle(entry);
  if (entry.closed) return;
  entry.idleTimer = setTimeout(() => {
    // Idle close: no traffic for IDLE_CLOSE_MS. Only close if nothing is
    // in flight; otherwise re-arm.
    if (entry.pending.size > 0) {
      armIdle(entry);
      return;
    }
    void closeEntry(entry);
  }, IDLE_CLOSE_MS);
  // Do not keep the process alive just for the idle timer.
  const t = entry.idleTimer as unknown as { unref?: () => void };
  if (typeof t.unref === 'function') t.unref();
}

function rejectAllPending(entry: PoolEntry, err: Error): void {
  for (const [, p] of entry.pending) {
    clearTimeout(p.timer);
    p.reject(err);
  }
  entry.pending.clear();
}

async function closeEntry(entry: PoolEntry): Promise<void> {
  if (entry.closed) return;
  entry.closed = true;
  clearIdle(entry);
  rejectAllPending(entry, new Error('wss connection closed'));
  try {
    if (
      entry.ws.readyState === WebSocket.OPEN ||
      entry.ws.readyState === WebSocket.CONNECTING
    ) {
      entry.ws.close();
    }
  } catch {
    /* ignore */
  }
}

function createEntry(baseUrl: string, token: string): PoolEntry {
  const protocols = token ? ['bearer', token] : ['bearer'];
  // eslint-disable-next-line no-console
  console.debug(`[aiwb:wss] connecting ${baseUrl} (token=${token ? 'yes' : 'NO'})`);
  const ws = new WebSocket(baseUrl, protocols);

  const entry: PoolEntry = {
    ws,
    pending: new Map(),
    idleTimer: null,
    closed: false,
    openPromise: Promise.resolve(),
  };

  entry.openPromise = new Promise<void>((resolve, reject) => {
    let settled = false;
    const onOpen = () => {
      if (settled) return;
      settled = true;
      // eslint-disable-next-line no-console
      console.debug(`[aiwb:wss] OPEN ${baseUrl}`);
      resolve();
    };
    const onError = (ev: Event) => {
      if (settled) return;
      settled = true;
      // eslint-disable-next-line no-console
      console.error(`[aiwb:wss] ERROR ${baseUrl}`, ev);
      reject(new Error(`wss connection failed: ${baseUrl}`));
    };
    ws.addEventListener('open', onOpen, { once: true });
    ws.addEventListener('error', onError, { once: true });
  });

  ws.addEventListener('message', (ev: MessageEvent) => {
    let frame: Record<string, unknown>;
    try {
      const raw = typeof ev.data === 'string' ? ev.data : String(ev.data);
      // eslint-disable-next-line no-console
      console.debug(`[aiwb:wss] RECV ${baseUrl} ${raw.slice(0, 300)}`);
      frame = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      // eslint-disable-next-line no-console
      console.error(`[aiwb:wss] RECV unparseable frame from ${baseUrl}`);
      return;
    }
    const id = typeof frame.id === 'string' ? frame.id : '';
    const pending = entry.pending.get(id);
    if (!pending) return;

    // Streaming chunk frame.
    if (typeof frame.chunk === 'string') {
      pending.chunks.push(frame.chunk);
      if (frame.final === true) {
        entry.pending.delete(id);
        clearTimeout(pending.timer);
        pending.resolve({
          status: pending.status ?? 200,
          headers: pending.headers ?? {},
          body: pending.chunks.join(''),
        });
        armIdle(entry);
      }
      return;
    }

    // Final (non-streaming) response frame.
    if (frame.final === true && pending.chunks.length > 0) {
      entry.pending.delete(id);
      clearTimeout(pending.timer);
      pending.resolve({
        status: pending.status ?? 200,
        headers: pending.headers ?? {},
        body: pending.chunks.join(''),
      });
      armIdle(entry);
      return;
    }

    const status = typeof frame.status === 'number' ? frame.status : 200;
    const headers =
      frame.headers && typeof frame.headers === 'object'
        ? (frame.headers as Record<string, string>)
        : {};
    let body = '';
    if (typeof frame.body === 'string') {
      body = frame.body;
    } else if (frame.body !== undefined && frame.body !== null) {
      body = JSON.stringify(frame.body);
    }
    entry.pending.delete(id);
    clearTimeout(pending.timer);
    pending.resolve({ status, headers, body });
    armIdle(entry);
  });

  ws.addEventListener('close', (ev: CloseEvent) => {
    // eslint-disable-next-line no-console
    console.debug(`[aiwb:wss] CLOSE ${baseUrl} code=${ev.code} reason=${ev.reason}`);
    entry.closed = true;
    clearIdle(entry);
    rejectAllPending(entry, new Error('wss connection closed'));
    const key = poolKey(baseUrl, token);
    if (pool.get(key) === entry) pool.delete(key);
  });

  ws.addEventListener('error', () => {
    // The close event will follow; nothing extra to do here.
  });

  return entry;
}

async function getEntry(baseUrl: string, token: string): Promise<PoolEntry> {
  const key = poolKey(baseUrl, token);
  let entry = pool.get(key);
  if (entry && (entry.closed || entry.ws.readyState === WebSocket.CLOSED)) {
    pool.delete(key);
    entry = undefined;
  }
  if (!entry) {
    entry = createEntry(baseUrl, token);
    pool.set(key, entry);
  }
  await entry.openPromise;
  if (entry.closed) {
    // Raced with a close; reopen once.
    pool.delete(key);
    entry = createEntry(baseUrl, token);
    pool.set(key, entry);
    await entry.openPromise;
  }
  return entry;
}

export async function openWss(baseUrl: string, token: string): Promise<WssClient> {
  const url = String(baseUrl || '').trim();
  if (!url) throw new Error('baseUrl is required');
  if (!/^wss?:\/\//i.test(url)) {
    throw new Error(`openWss expects a ws:// or wss:// URL, got: ${url}`);
  }

  const client: WssClient = {
    async call(method, path, headers, body, opts) {
      const entry = await getEntry(url, token);
      clearIdle(entry);
      const id = nextRequestId();
      const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

      const frame: Record<string, unknown> = {
        id,
        method: String(method || 'GET').toUpperCase(),
        path: String(path || '/'),
      };
      if (headers && Object.keys(headers).length > 0) frame.headers = headers;
      if (body !== undefined) frame.body = body;

      return new Promise<WssResponse>((resolve, reject) => {
        const timer = setTimeout(() => {
          // eslint-disable-next-line no-console
          console.error(`[aiwb:wss] TIMEOUT ${url} ${method} ${path} after ${timeoutMs}ms`);
          entry.pending.delete(id);
          reject(new Error(`wss request timed out after ${timeoutMs}ms`));
          armIdle(entry);
        }, timeoutMs);
        const t = timer as unknown as { unref?: () => void };
        if (typeof t.unref === 'function') t.unref();

        entry.pending.set(id, {
          resolve,
          reject,
          timer,
          chunks: [],
        });

        try {
          const payload = JSON.stringify(frame);
          // eslint-disable-next-line no-console
          console.debug(`[aiwb:wss] SEND ${url} ${payload.slice(0, 300)}`);
          entry.ws.send(payload);
        } catch (e) {
          // eslint-disable-next-line no-console
          console.error(`[aiwb:wss] SEND FAILED ${url}`, e);
          entry.pending.delete(id);
          clearTimeout(timer);
          reject(e instanceof Error ? e : new Error(String(e)));
          armIdle(entry);
        }
      });
    },

    async close() {
      const key = poolKey(url, token);
      const entry = pool.get(key);
      if (entry) {
        pool.delete(key);
        await closeEntry(entry);
      }
    },
  };

  // Eagerly establish the connection so auth failures surface at open time.
  // eslint-disable-next-line no-console
  console.debug(`[aiwb:wss] openWss(${url}) awaiting connection…`);
  await getEntry(url, token);
  // eslint-disable-next-line no-console
  console.debug(`[aiwb:wss] openWss(${url}) connected`);
  return client;
}

/** Close every pooled connection. Intended for tests and teardown. */
export async function closeAllWss(): Promise<void> {
  const entries = Array.from(pool.values());
  pool.clear();
  await Promise.all(entries.map((e) => closeEntry(e)));
}