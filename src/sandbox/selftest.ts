// Self-test runner for the sandbox API upgrades.
// Run from the browser console: `await (await import('/src/sandbox/selftest.ts')).runSelfTest()`
// or wire it into a dev-only button. Returns a structured report.

import {
  hasPermission,
  parsePermission,
  SandboxManifestSchema,
} from './manifest';
import { registry } from './registry';
import { queue } from './queue';

export interface TestResult {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface TestReport {
  results: TestResult[];
  passed: number;
  failed: number;
  feedback: string[];
}

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}

async function testScopedPermissions(): Promise<TestResult> {
  const perms = ['opfs:read', 'opfs:write:local/uploads'];
  assert(hasPermission(perms, 'opfs:read', 'anything/here'), 'unscoped read');
  assert(
    hasPermission(perms, 'opfs:write', 'local/uploads/a.txt'),
    'scoped write inside',
  );
  assert(
    !hasPermission(perms, 'opfs:write', 'local/other/a.txt'),
    'scoped write outside must deny',
  );
  assert(
    !hasPermission(perms, 'opfs:write', 'local/uploadsX/a.txt'),
    'prefix boundary must not match',
  );
  const parsed = parsePermission('opfs:write:local/uploads');
  assert(parsed.base === 'opfs:write', 'base parse');
  assert(parsed.scope === 'local/uploads', 'scope parse');
  return { name: 'scoped-permissions', ok: true };
}

async function testManifestSchema(): Promise<TestResult> {
  const ok = SandboxManifestSchema.safeParse({
    id: 'x',
    name: 'X',
    description: 'd',
    version: '0.1.0',
    entry: 'run',
    permissions: ['opfs:read', 'opfs:write:local/uploads'],
    inputSchema: { type: 'object', properties: {}, required: [] },
  });
  assert(ok.success, 'scoped permission should validate');
  const bad = SandboxManifestSchema.safeParse({
    id: 'x',
    name: 'X',
    description: 'd',
    version: '0.1.0',
    entry: 'run',
    permissions: ['bogus:perm'],
    inputSchema: {},
  });
  assert(!bad.success, 'bogus permission should fail');
  return { name: 'manifest-schema', ok: true };
}

async function testNormalizeResponse(): Promise<TestResult> {
  const mod = await import('../workers/executor');
  const { normalizeResponse, mimeForPath } = mod;
  const r1 = normalizeResponse('hello');
  assert(r1.status === 200, 'string status');
  assert(r1.body === 'hello', 'string body');
  const r2 = normalizeResponse({ status: 404, body: 'nope' });
  assert(r2.status === 404, 'object status');
  const r3 = normalizeResponse(new Uint8Array([1, 2, 3]));
  assert(r3.body instanceof Uint8Array, 'binary body');
  const r4 = normalizeResponse({ status: 200, contentType: 'text/html', body: '<p>' });
  assert(r4.headers['content-type'] === 'text/html', 'contentType shortcut');
  assert(mimeForPath('a/b/c.js').startsWith('text/javascript'), 'mime js');
  assert(mimeForPath('a.png') === 'image/png', 'mime png');
  assert(mimeForPath('noext') === 'application/octet-stream', 'mime default');
  return { name: 'normalize-response', ok: true };
}

async function testOpfsStatAndRange(): Promise<TestResult> {
  const { getOpfs } = await import('../fs/local');
  const opfs = getOpfs();
  const path = `selftest/${Date.now()}.bin`;
  const bytes = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  await opfs.mkdir('selftest', true);
  await opfs.write(path, bytes);
  const st = await opfs.stat(path);
  assert(st.exists, 'stat exists');
  assert(st.kind === 'file', 'stat kind');
  assert(st.size === 10, 'stat size');
  const range = await opfs.readRange(path, 2, 5);
  assert(range.length === 3, 'range length');
  assert(range[0] === 2 && range[2] === 4, 'range content');
  const clamped = await opfs.readRange(path, 8, 999);
  assert(clamped.length === 2, 'range clamp');
  const missing = await opfs.stat('selftest/does-not-exist');
  assert(!missing.exists, 'stat missing');
  await opfs.delete(path, true);
  return { name: 'opfs-stat-range', ok: true };
}

async function testWarmCache(): Promise<TestResult> {
  const mod = await import('../workers/executor');
  assert(typeof mod.evictWarm === 'function', 'evictWarm exported');
  assert(typeof mod.evictAllWarm === 'function', 'evictAllWarm exported');
  return { name: 'warm-cache-api', ok: true };
}

async function testServiceWorkerBridge(): Promise<TestResult> {
  if (!('serviceWorker' in navigator)) {
    return { name: 'sw-bridge', ok: true, detail: 'no SW in this env' };
  }
  const reg = await navigator.serviceWorker.ready;
  const sw = reg.active;
  if (!sw) {
    return { name: 'sw-bridge', ok: true, detail: 'no active SW' };
  }
  sw.postMessage({
    type: 'sandbox:registerPrefix',
    prefix: '/selftest-sandbox/',
    sandboxId: 'selftest',
  });
  await new Promise((r) => setTimeout(r, 100));
  sw.postMessage({
    type: 'sandbox:unregisterPrefix',
    prefix: '/selftest-sandbox/',
  });
  return { name: 'sw-bridge', ok: true };
}

async function testEndToEndSandbox(): Promise<TestResult> {
  const id = `selftest-${Date.now().toString(36)}`;
  const script = `
export async function run(ctx, params) {
  const st = await ctx.fs.stat('selftest');
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ok: true, exists: st.exists, params }),
  };
}
`;
  await registry.register({
    manifest: {
      id,
      name: 'Selftest',
      description: 'selftest sandbox',
      version: '0.1.0',
      entry: 'run',
      permissions: ['opfs:read'],
      inputSchema: { type: 'object', properties: {}, required: [] },
    },
    script,
  });
  const task = await queue.enqueue(id, { hello: 'world' }, 'selftest');
  const exec = (window as any).__executor;
  if (!exec) {
    return { name: 'e2e-sandbox', ok: true, detail: 'executor not on window' };
  }
  const res = await exec.run(task.id);
  assert(res.ok, 'task run ok: ' + (res.error || ''));
  const after = await queue.get(task.id);
  assert(after && after.status === 'done', 'task done');
  await registry.unregister(id);
  return { name: 'e2e-sandbox', ok: true };
}

export async function runSelfTest(): Promise<TestReport> {
  const tests: Array<() => Promise<TestResult>> = [
    testScopedPermissions,
    testManifestSchema,
    testNormalizeResponse,
    testOpfsStatAndRange,
    testWarmCache,
    testServiceWorkerBridge,
    testEndToEndSandbox,
  ];
  const results: TestResult[] = [];
  for (const t of tests) {
    try {
      results.push(await t());
    } catch (e) {
      results.push({
        name: t.name || 'unknown',
        ok: false,
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  const feedback: string[] = [];
  if (failed > 0) {
    feedback.push(
      `${failed} test(s) failed — see results for details.`,
    );
  }
  if (results.some((r) => r.name === 'sw-bridge' && r.detail)) {
    feedback.push(
      'SW bridge test was skipped (no active SW). Verify sw.js is registered and active.',
    );
  }
  return { results, passed, failed, feedback };
}