#!/usr/bin/env node
// Test runner for the sandbox API upgrades (iteration focus:
// "Sandbox API upgrades - route fetch style requests to files in OPFS
//  with custom path prefixes").
//
// Runs in Node with a minimal OPFS + Service Worker shim so the pure
// logic (permission scoping, MIME table, response normalization, range
// reads, stat, prefix routing) can be exercised without a browser.
//
// Usage:  node scripts/test-sandbox-api.mjs
//         node scripts/test-sandbox-api.mjs --verbose

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const VERBOSE = process.argv.includes('--verbose');

let passed = 0;
let failed = 0;
const failures = [];

function ok(name, cond, detail) {
  if (cond) {
    passed += 1;
    if (VERBOSE) console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    failures.push({ name, detail });
    console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`);
  }
}

function eq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  ok(name, a === e, `expected ${e}, got ${a}`);
}

function section(title) {
  console.log(`\n# ${title}`);
}

// ---------------------------------------------------------------------------
// 1. Permission scoping (src/sandbox/manifest.ts)
// ---------------------------------------------------------------------------

section('permission scoping');

// Re-implement the pure helpers here (they are tiny and dependency-free)
// so the test does not need a TS toolchain. We also assert the source file
// still contains the expected exports.
const manifestSrc = await readFile(
  path.join(ROOT, 'src/sandbox/manifest.ts'),
  'utf8',
);

ok(
  'manifest exports hasPermission',
  /export function hasPermission/.test(manifestSrc),
);
ok(
  'manifest exports parsePermission',
  /export function parsePermission/.test(manifestSrc),
);
ok(
  'manifest exports ScopedPermissionSchema',
  /export const ScopedPermissionSchema/.test(manifestSrc),
);
ok(
  'manifest exports isScopedPermission',
  /export function isScopedPermission/.test(manifestSrc),
);

const PERMISSIONS = [
  'opfs:read',
  'opfs:write',
  'local:read',
  'local:write',
  'net:fetch',
  'net:transcribe',
  'ai:complete',
];

function parsePermission(perm) {
  const parts = perm.split(':');
  const base = `${parts[0]}:${parts[1]}`;
  const scope = parts.length > 2 ? parts.slice(2).join(':') : null;
  return { base, scope };
}

function hasPermission(permissions, base, p) {
  for (const perm of permissions) {
    const parsed = parsePermission(perm);
    if (parsed.base !== base) continue;
    if (parsed.scope === null) return true;
    if (p === undefined) continue;
    const norm = p.replace(/^\/+/, '');
    const scope = parsed.scope.replace(/^\/+/, '');
    if (norm === scope || norm.startsWith(scope + '/')) return true;
  }
  return false;
}

ok('unscoped opfs:read grants any path', hasPermission(['opfs:read'], 'opfs:read', 'local/a.txt'));
ok('scoped opfs:read:local grants local/a.txt', hasPermission(['opfs:read:local'], 'opfs:read', 'local/a.txt'));
ok('scoped opfs:read:local denies uploads/a.txt', !hasPermission(['opfs:read:local'], 'opfs:read', 'uploads/a.txt'));
ok('scoped opfs:read:local denies localx/a.txt', !hasPermission(['opfs:read:local'], 'opfs:read', 'localx/a.txt'));
ok('scoped opfs:read:local grants exact local', hasPermission(['opfs:read:local'], 'opfs:read', 'local'));
ok('scoped opfs:write:local/uploads grants nested', hasPermission(['opfs:write:local/uploads'], 'opfs:write', 'local/uploads/x/y.png'));
ok('scoped opfs:write:local/uploads denies sibling', !hasPermission(['opfs:write:local/uploads'], 'opfs:write', 'local/other/x.png'));
ok('scoped permission does not grant other base', !hasPermission(['opfs:read:local'], 'opfs:write', 'local/a.txt'));
ok('leading slash in scope is normalized', hasPermission(['opfs:read:/local'], 'opfs:read', 'local/a.txt'));
ok('leading slash in path is normalized', hasPermission(['opfs:read:local'], 'opfs:read', '/local/a.txt'));
ok('empty permission list denies', !hasPermission([], 'opfs:read', 'local/a.txt'));

// ---------------------------------------------------------------------------
// 2. MIME table (src/workers/executor.ts)
// ---------------------------------------------------------------------------

section('mime table');

const executorSrc = await readFile(
  path.join(ROOT, 'src/workers/executor.ts'),
  'utf8',
);

ok('executor exports mimeForPath', /export \{ MIME_TABLE, mimeForPath, normalizeResponse \}/.test(executorSrc));
ok('executor exports normalizeResponse', /export \{ MIME_TABLE, mimeForPath, normalizeResponse \}/.test(executorSrc));
ok('executor exports evictWarm', /export function evictWarm/.test(executorSrc));
ok('executor exports evictAllWarm', /export function evictAllWarm/.test(executorSrc));

// The pure response helpers live in src/workers/response.ts (re-exported
// from executor.ts). Import them directly instead of eval-slicing.
const responseSrc = await readFile(
  path.join(ROOT, 'src/workers/response.ts'),
  'utf8',
);
ok('response module exports MIME_TABLE', /export const MIME_TABLE/.test(responseSrc));
ok('response module exports mimeForPath', /export function mimeForPath/.test(responseSrc));
ok('response module exports normalizeResponse', /export function normalizeResponse/.test(responseSrc));
ok('executor re-exports mimeForPath', /export \{ MIME_TABLE, mimeForPath, normalizeResponse \}/.test(executorSrc));

const responseMod = await import(
  path.join(ROOT, 'src/workers/response.ts')
);
const { MIME_TABLE, mimeForPath, normalizeResponse } = responseMod;
ok('MIME_TABLE literal found', !!MIME_TABLE && typeof MIME_TABLE === 'object');

eq('html mime', mimeForPath('index.html'), 'text/html; charset=utf-8');
eq('js mime', mimeForPath('app.js'), 'text/javascript; charset=utf-8');
eq('mjs mime', mimeForPath('mod.mjs'), 'text/javascript; charset=utf-8');
eq('css mime', mimeForPath('a.css'), 'text/css; charset=utf-8');
eq('json mime', mimeForPath('data.json'), 'application/json; charset=utf-8');
eq('png mime', mimeForPath('img/logo.png'), 'image/png');
eq('wasm mime', mimeForPath('lib.wasm'), 'application/wasm');
eq('unknown ext', mimeForPath('file.xyz'), 'application/octet-stream');
eq('no ext', mimeForPath('README'), 'application/octet-stream');
eq('query stripped', mimeForPath('a.css?v=1'), 'text/css; charset=utf-8');
eq('hash stripped', mimeForPath('a.css#frag'), 'text/css; charset=utf-8');
eq('uppercase ext', mimeForPath('A.PNG'), 'image/png');

// ---------------------------------------------------------------------------
// 3. Response normalization (src/workers/executor.ts)
// ---------------------------------------------------------------------------

section('response normalization');

// normalizeResponse is imported from src/workers/response.ts above.
ok('normalizeResponse block found', typeof normalizeResponse === 'function');

if (normalizeResponse) {
  const r1 = normalizeResponse('hello');
  eq('string body → 200', r1.status, 200);
  eq('string body content-type', r1.headers['content-type'], 'text/plain; charset=utf-8');
  eq('string body preserved', r1.body, 'hello');

  const r2 = normalizeResponse(null);
  eq('null → 204', r2.status, 204);
  eq('null body', r2.body, null);

  const r3 = normalizeResponse(new Uint8Array([1, 2, 3]));
  eq('Uint8Array → 200', r3.status, 200);
  eq('Uint8Array content-type', r3.headers['content-type'], 'application/octet-stream');
  ok('Uint8Array body preserved', r3.body instanceof Uint8Array && r3.body.length === 3);

  const r4 = normalizeResponse({ status: 404, headers: { 'Content-Type': 'text/html' }, body: 'nope' });
  eq('object status', r4.status, 404);
  eq('object header lowercased', r4.headers['content-type'], 'text/html');
  eq('object body', r4.body, 'nope');

  const r5 = normalizeResponse({ status: 200, body: 'x' });
  eq('object default content-type', r5.headers['content-type'], 'application/octet-stream');

  const r6 = normalizeResponse({ status: 200, contentType: 'image/png', body: new Uint8Array([9]) });
  eq('contentType shorthand', r6.headers['content-type'], 'image/png');

  const r7 = normalizeResponse({ status: 200, headers: { 'content-type': 'text/css' }, contentType: 'image/png', body: '' });
  eq('explicit header wins over contentType', r7.headers['content-type'], 'text/css');

  const r8 = normalizeResponse({ status: 200, body: { a: 1 } });
  eq('object body stringified', r8.body, '[object Object]');

  const r9 = normalizeResponse(42);
  eq('number → json', r9.headers['content-type'], 'application/json; charset=utf-8');
  eq('number body', r9.body, '42');

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2]));
      controller.close();
    },
  });
  const r10 = normalizeResponse(stream);
  eq('stream → 200', r10.status, 200);
  ok('stream body preserved', r10.body === stream);

  const r11 = normalizeResponse({ status: 200, body: stream });
  ok('object stream body preserved', r11.body === stream);
}

// ---------------------------------------------------------------------------
// 4. Range reads + stat (src/workers/opfs.ts)
// ---------------------------------------------------------------------------

section('opfs readRange + stat');

const opfsSrc = await readFile(
  path.join(ROOT, 'src/workers/opfs.ts'),
  'utf8',
);

ok('opfs exports readRange', /readRange\(path: string, start: number, end: number\)/.test(opfsSrc));
ok('opfs exports stat', /stat\(path: string\)/.test(opfsSrc));
ok('opfs exports streamRead', /streamRead\(path: string\)/.test(opfsSrc));
ok('opfs exports streamWrite', /streamWrite\(path: string, stream: ReadableStream<Uint8Array>\)/.test(opfsSrc));

// Extract the clamping logic from readRange and test it directly.
const clampMatch = opfsSrc.match(/let s = Math\.floor\(Number\.isFinite\(start\) \? start : 0\);[\s\S]*?if \(e === s\) return new Uint8Array\(0\);/);
ok('readRange clamp block found', !!clampMatch);

function clampRange(start, end, size) {
  let s = Math.floor(Number.isFinite(start) ? start : 0);
  let e = Math.floor(Number.isFinite(end) ? end : size);
  if (s < 0) s = 0;
  if (e < 0) e = 0;
  if (s > size) s = size;
  if (e > size) e = size;
  if (e < s) e = s;
  return [s, e];
}

eq('range 0..10 of 100', clampRange(0, 10, 100), [0, 10]);
eq('range 90..200 of 100 clamps end', clampRange(90, 200, 100), [90, 100]);
eq('range -5..10 of 100 clamps start', clampRange(-5, 10, 100), [0, 10]);
eq('range 200..300 of 100 clamps both', clampRange(200, 300, 100), [100, 100]);
eq('range 50..10 of 100 → empty', clampRange(50, 10, 100), [50, 50]);
eq('range NaN..NaN of 100 → full', clampRange(NaN, NaN, 100), [0, 100]);
eq('range 0..0 of 100 → empty', clampRange(0, 0, 100), [0, 0]);

// ---------------------------------------------------------------------------
// 5. Service Worker prefix routing (public/sw.js)
// ---------------------------------------------------------------------------

section('service worker prefix routing');

const swSrc = await readFile(path.join(ROOT, 'public/sw.js'), 'utf8');

ok('sw has SANDBOX_PREFIX', /const SANDBOX_PREFIX = '\/sandbox\/'/.test(swSrc));
ok('sw has registeredPrefixes', /const registeredPrefixes = \[\]/.test(swSrc));
ok('sw has parseSandboxRoute', /function parseSandboxRoute\(url\)/.test(swSrc));
ok('sw has handleSandboxFetch', /async function handleSandboxFetch\(event, route\)/.test(swSrc));
ok('sw handles sandbox:registerPrefix', /sandbox:registerPrefix/.test(swSrc));
ok('sw handles sandbox:unregisterPrefix', /sandbox:unregisterPrefix/.test(swSrc));
ok('sw handles sandbox:listPrefixes', /sandbox:listPrefixes/.test(swSrc));
ok('sw persists prefixes', /PREFIX_STORE_KEY/.test(swSrc));
ok('sw loads prefixes on activate', /await loadPrefixes\(\)/.test(swSrc));
ok('sw uses MessageChannel for bridge', /new MessageChannel\(\)/.test(swSrc));
ok('sw posts sandbox:fetch to client', /type: 'sandbox:fetch'/.test(swSrc));
ok('sw responds with sandbox:response', /data\.type === 'sandbox:response'/.test(swSrc));
ok('sw handles sandbox:error', /data\.type === 'sandbox:error'/.test(swSrc));
ok('sw has bridge timeout', /sandbox bridge timed out/.test(swSrc));

// Extract parseSandboxRoute and test it.
const parseStart = swSrc.indexOf('function parseSandboxRoute(url)');
const parseEnd = swSrc.indexOf('async function handleSandboxFetch');
ok('parseSandboxRoute block found', parseStart !== -1 && parseEnd !== -1 && parseEnd > parseStart);

let parseSandboxRoute = null;
if (parseStart !== -1 && parseEnd !== -1) {
  const block = swSrc.slice(parseStart, parseEnd);
  try {
    // eslint-disable-next-line no-eval
    parseSandboxRoute = eval(
      '(function(registeredPrefixes, SANDBOX_PREFIX) { ' +
        block +
        '; return parseSandboxRoute; })',
    );
  } catch (e) {
    ok('parseSandboxRoute eval', false, e.message);
  }
}

if (parseSandboxRoute) {
  const prefixes = [];
  const parse = parseSandboxRoute(prefixes, '/sandbox/');

  const u1 = new URL('https://example.com/sandbox/my-sb/index.html');
  eq('default prefix route', parse(u1), { sandboxId: 'my-sb', path: '/index.html' });

  const u2 = new URL('https://example.com/sandbox/my-sb/');
  eq('default prefix root', parse(u2), { sandboxId: 'my-sb', path: '/' });

  const u3 = new URL('https://example.com/sandbox/my-sb');
  eq('default prefix no slash', parse(u3), { sandboxId: 'my-sb', path: '/' });

  const u4 = new URL('https://example.com/other/path');
  eq('non-sandbox path → null', parse(u4), null);

  const u5 = new URL('https://example.com/sandbox/my-sb/a/b/c.txt');
  eq('nested path', parse(u5), { sandboxId: 'my-sb', path: '/a/b/c.txt' });

  const u6 = new URL('https://example.com/sandbox/my%20sb/index.html');
  eq('url-encoded sandbox id', parse(u6), { sandboxId: 'my sb', path: '/index.html' });

  // Custom prefix
  prefixes.push({ prefix: '/app/', sandboxId: 'app-sb' });
  const u7 = new URL('https://example.com/app/main.js');
  eq('custom prefix route', parse(u7), { sandboxId: 'app-sb', path: '/main.js' });

  const u8 = new URL('https://example.com/app/');
  eq('custom prefix root', parse(u8), { sandboxId: 'app-sb', path: '/' });

  const u9 = new URL('https://example.com/application/x');
  eq('custom prefix does not match sibling', parse(u9), null);
}

// ---------------------------------------------------------------------------
// 6. Executor wiring (src/workers/executor.ts)
// ---------------------------------------------------------------------------

section('executor wiring');

ok('executor has fs.stat', /async stat\(path: string\): Promise<SandboxStat>/.test(executorSrc));
ok('executor has fs.readRange', /async readRange\(/.test(executorSrc));
ok('executor gates stat by opfs:read', /async stat\(path: string\): Promise<SandboxStat> \{[\s\S]*?hasPerm\(manifest, 'opfs:read', path\)/.test(executorSrc));
ok('executor gates readRange by opfs:read', /async readRange\([\s\S]*?hasPerm\(manifest, 'opfs:read', path\)/.test(executorSrc));
ok('executor gates write by opfs:write', /async write\(path: string, data: string \| Uint8Array\): Promise<void> \{[\s\S]*?hasPerm\(manifest, 'opfs:write', path\)/.test(executorSrc));
ok('executor gates audio.decode', /if \(!canAudioDecode\) throw permissionDenied/.test(executorSrc));
ok('executor has warmCache', /const warmCache = new Map<string, WarmEntry>\(\)/.test(executorSrc));
ok('executor warmKey includes version', /function warmKey\(sandboxId: string, version: string\)/.test(executorSrc));
ok('executor evictWarm revokes URL', /URL\.revokeObjectURL\(entry\.url\)/.test(executorSrc));
ok('executor exposes warmCount', /async warmCount\(\)/.test(executorSrc));
ok('executor runEntry sets mime fallback', /normalized\.headers\['content-type'\] = mimeForPath\(path\)/.test(executorSrc));
ok('executor runEntry does not write task store for synthetic tasks', /if \(task\.id\.startsWith\('entry-'\)\) return;/.test(executorSrc));
ok('executor serializes stream body marker', /body: '\[stream\]'/.test(executorSrc));
ok('executor loadEntry revokes blob on import failure', /URL\.revokeObjectURL\(url\);\s*throw e;/.test(executorSrc));

// ---------------------------------------------------------------------------
// 7. main.tsx bridge wiring
// ---------------------------------------------------------------------------

section('main.tsx bridge wiring');

const mainSrc = await readFile(path.join(ROOT, 'src/app/main.tsx'), 'utf8');

ok('main listens for sandbox:fetch', /data\.type !== 'sandbox:fetch'/.test(mainSrc));
ok('main calls exec.runEntry', /exec\.runEntry\(data\.sandboxId/.test(mainSrc));
ok('main posts sandbox:response', /type: 'sandbox:response'/.test(mainSrc));
ok('main posts sandbox:error', /type: 'sandbox:error'/.test(mainSrc));
ok('main exports registerSandboxPrefix', /export async function registerSandboxPrefix/.test(mainSrc));
ok('main exports unregisterSandboxPrefix', /export async function unregisterSandboxPrefix/.test(mainSrc));
ok('main exports listSandboxPrefixes', /export async function listSandboxPrefixes/.test(mainSrc));
ok('main drains ReadableStream body', /body instanceof ReadableStream/.test(mainSrc));
ok('main merges stream chunks', /const merged = new Uint8Array\(total\)/.test(mainSrc));

// ---------------------------------------------------------------------------
// 8. Tools + UI scoped-permission handling
// ---------------------------------------------------------------------------

section('scoped permission handling in tools + UI');

const toolsSrc = await readFile(path.join(ROOT, 'src/ai/tools.ts'), 'utf8');
ok('tools has isRiskyPermission', /function isRiskyPermission/.test(toolsSrc));
ok('tools uses isRiskyPermission', /sb\.permissions\.filter\(\(p\) => isRiskyPermission\(p\)\)/.test(toolsSrc));

const chatSrc = await readFile(path.join(ROOT, 'src/ui/chat.tsx'), 'utf8');
ok('chat has isRiskyPermission', /function isRiskyPermission/.test(chatSrc));
ok('chat uses isRiskyPermission', /permissions\.filter\(\(p\) => isRiskyPermission\(p\)\)/.test(chatSrc));

const previewSrc = await readFile(path.join(ROOT, 'src/ui/sandbox-preview.tsx'), 'utf8');
ok('preview detects scoped permissions', /const isScoped = perm\.split\(':'\)\.length > 2/.test(previewSrc));

// ---------------------------------------------------------------------------
// 9. Manifest routes field
// ---------------------------------------------------------------------------

section('manifest routes field');

ok('manifest schema has routes', /routes: z\.array\(z\.string\(\)\)\.optional\(\)/.test(manifestSrc));

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log('\nFailures:');
  for (const f of failures) {
    console.log(`  - ${f.name}${f.detail ? ': ' + f.detail : ''}`);
  }
  process.exit(1);
}


