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

import('../sandbox/queue')
  .then((q) => q.markAllRunningInterrupted())
  .then((n) => {
    if (n > 0) {
      console.log('marked', n, 'orphaned running task(s) as interrupted');
    }
  })
  .catch((e) => console.error('markAllRunningInterrupted failed', e));


