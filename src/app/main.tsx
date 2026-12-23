import { render } from 'preact';
import * as Comlink from 'comlink';
import { App } from './App';
import './styles.css';
import type { ExecutorApi } from '../workers/executor';
import { startAudioDecodeService } from './audio-decode-service';

startAudioDecodeService();

const root = document.getElementById('root');
if (root) {
  render(<App />, root);
}

async function smoke(): Promise<void> {
  const worker = new Worker(
    new URL('../workers/executor.ts', import.meta.url),
    { type: 'module' },
  );
  const api = Comlink.wrap<ExecutorApi>(worker);
    (window as any).__executor = api;
    if (import.meta.env.DEV) {
	Promise.all([
	    import('../sandbox/queue'),
	    import('../sandbox/registry'),
	    import('../ai/tools'),
	]).then(([queue, registry, tools]) => {
	    (window as any).__queue = queue;
	    (window as any).__registry = registry;
	    (window as any).__tools = tools;
	});
    }
  const res = await api.ping();
  if (typeof res.pongAt === 'number') {
    window.dispatchEvent(
      new CustomEvent('hauki:ping', { detail: { pongAt: res.pongAt } }),
    );
  }
}

smoke().catch((err) => console.error('ping failed', err));

navigator.serviceWorker?.ready.then((reg) => {
  reg.active?.postMessage({ type: 'sw:scan' });
  console.log('sw:scan posted to wake stale-task scan');
});

export async function registerSandboxPrefix(
  prefix: string,
  sandboxId: string,
): Promise<void> {
  const reg = await navigator.serviceWorker?.ready;
  reg?.active?.postMessage({
    type: 'sandbox:registerPrefix',
    prefix,
    sandboxId,
  });
}

export async function unregisterSandboxPrefix(prefix: string): Promise<void> {
  const reg = await navigator.serviceWorker?.ready;
  reg?.active?.postMessage({ type: 'sandbox:unregisterPrefix', prefix });
}

export async function listSandboxPrefixes(): Promise<
  Array<{ prefix: string; sandboxId: string }>
> {
  const reg = await navigator.serviceWorker?.ready;
  if (!reg?.active) return [];
  return await new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (ev) => {
      const data = ev.data;
      if (data && data.type === 'sandbox:prefixes') {
        resolve(data.prefixes || []);
      } else {
        resolve([]);
      }
    };
    if (reg.active) {
	reg.active.postMessage({ type: 'sandbox:listPrefixes' }, [channel.port2]);
    }  
    setTimeout(() => resolve([]), 2000);
  });
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', async (ev) => {
    const data = ev.data;
    if (!data || data.type !== 'sandbox:fetch') return;
    const port = ev.ports && ev.ports[0];
    if (!port) return;
    try {
      const exec = (window as any).__executor;
      if (!exec || typeof exec.runEntry !== 'function') {
        port.postMessage({
          type: 'sandbox:error',
          error: 'executor not available',
        });
        return;
      }
      const resp = await exec.runEntry(data.sandboxId, {
        path: data.path,
        method: data.method,
        url: data.url,
        headers: data.headers,
      });
      if (!resp.headers || !resp.headers['content-type']) {
        const { mimeForPath } = await import('../workers/executor');
        resp.headers = resp.headers || {};
        resp.headers['content-type'] = mimeForPath(data.path || '');
      }
      let body = resp.body;
      if (body instanceof ReadableStream) {
        const reader = body.getReader();
        const chunks = [];
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) chunks.push(value);
        }
        const total = chunks.reduce((n, c) => n + c.byteLength, 0);
        const merged = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) {
          merged.set(c, off);
          off += c.byteLength;
        }
        body = merged;
      }
      port.postMessage({
        type: 'sandbox:response',
        status: resp.status,
        headers: resp.headers,
        body,
      });
    } catch (err) {
      port.postMessage({
        type: 'sandbox:error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

import('../sandbox/queue')
  .then((q) => q.markAllRunningInterrupted())
  .then((n) => {
    if (n > 0) {
      console.log('marked', n, 'orphaned running task(s) as interrupted');
    }
  })
  .catch((e) => console.error('markAllRunningInterrupted failed', e));


