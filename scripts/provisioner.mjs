#!/usr/bin/env node
// scripts/provisioner.mjs — generic HTTP shell that delegates to scripts.
// Usage: node provisioner.mjs [config.json]
//        PROVISIONER_CONFIG=... node provisioner.mjs

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

// ---------- config ----------
const cfgPath = path.resolve(process.argv[2] || process.env.PROVISIONER_CONFIG || './provisioner.config.json');
if (!fsSync.existsSync(cfgPath)) {
    console.error(`config not found: ${cfgPath}`);
    process.exit(1);
}
const config = JSON.parse(await fs.readFile(cfgPath, 'utf-8'));
const cfgDir = path.dirname(cfgPath);

const port          = Number(config.port || process.env.PORT || 17779);
const TOKEN         = config.token || process.env.PROVISIONER_TOKEN || 'prov-token';
const TIMEOUT_MS    = Number(config.scriptTimeoutMs || 120000);
const DEFAULT_WSS   = config.wssEndpoint || '';
const STATE_FILE    = config.stateFile ? path.resolve(cfgDir, config.stateFile) : null;

// resolve script paths relative to config file
const SCRIPTS = {};
for (const [k, v] of Object.entries(config.scripts || {})) {
    SCRIPTS[k] = path.isAbsolute(v) ? v : path.resolve(cfgDir, v);
}

// ---------- state ----------
/** @type {Map<string, any>} */
const instances = new Map();
/** @type {Map<string, import('child_process').ChildProcess>} */
const pendingOps = new Map(); // instanceId → currently-running child (for cancel-on-destroy)

function loadStateSync() {
    if (!STATE_FILE) return;
    try {
	const data = JSON.parse(fsSync.readFileSync(STATE_FILE, 'utf-8'));
	for (const [id, rec] of Object.entries(data)) instances.set(id, rec);
    } catch (e) {
	if (e.code !== 'ENOENT') console.warn('state load:', e.message);
    }
}
function saveState() {
    if (!STATE_FILE) return;
    try {
	fsSync.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
	fsSync.writeFileSync(STATE_FILE, JSON.stringify(Object.fromEntries(instances), null, 2));
    } catch (e) { console.warn('state save:', e.message); }
}

// ---------- script runner ----------
/**
 * Runs `script` with JSON payload on stdin.
 * Script MUST: exit 0 on success (stdout = JSON or empty), exit !=0 on failure
 *              (stderr = human error, optional JSON stdout with {error}).
 */

function runScript(name, payload, opts = {}) {
    const scriptPath = SCRIPTS[name];
    if (!scriptPath) return Promise.reject(Object.assign(new Error(`action "${name}" not configured`), { status: 501 }));
    const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
    
    return new Promise((resolve, reject) => {
	const child = spawn(scriptPath, [], {
	    stdio: ['pipe', 'pipe', 'pipe'],
	    env: { ...process.env, PROV_ACTION: name },
	});
	if (opts.onSpawn) opts.onSpawn(child);

	let out = '', err = '', killed = false;
	const t = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, timeoutMs);

	child.stdout.on('data', (d) => (out += d));
	child.stderr.on('data', (d) => (err += d));
	child.on('error', (e) => { clearTimeout(t); reject(new Error(`spawn ${name}: ${e.message}`)); });
	child.on('close', (code) => {
	    clearTimeout(t);
	    if (killed) return reject(new Error(`${name} timed out after ${timeoutMs}ms`));
	    if (code !== 0) {
		let msg = err.trim() || `${name} exited ${code}`;
		try { const j = JSON.parse(out); if (j?.error) msg = j.error; } catch {}
		return reject(new Error(msg));
	    }
	    const trimmed = out.trim();
	    if (!trimmed) return resolve({});
	    try { resolve(JSON.parse(trimmed)); }
	    catch (e) { reject(new Error(`${name}: invalid JSON on stdout: ${e.message}`)); }
	});

	try { child.stdin.end(JSON.stringify(payload || {})); }
	catch (e) { reject(e); }
    });
}

// ---------- http helpers ----------
const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
};
const send = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...CORS });
    res.end(body === undefined ? '' : JSON.stringify(body));
};
const readBody = (req) => new Promise((resolve) => {
    let buf = '';
    req.on('data', (c) => (buf += c));
    req.on('end', () => {
	if (!buf) return resolve(null);
	try { resolve(JSON.parse(buf)); } catch { resolve(buf); }
    });
});
const authorized = (req) => req.headers['authorization'] === `Bearer ${TOKEN}`;
const randomId   = () => crypto.randomBytes(6).toString('hex');

// ---------- well-known ----------
const LIFECYCLE_ACTIONS = ['status','start','stop','suspend','resume','snapshot','restore','exec'];
const configuredActions = LIFECYCLE_ACTIONS.filter((a) => SCRIPTS[a]);
const wellKnown = {
    version: '1.0.0',
    protocolVersion: 'v1',
    id: config.id || 'generic-prov',
    name: config.name || 'Generic Provisioner',
    description: config.description || '',
    owner: config.owner || { displayName: 'unknown' },
    capabilities: config.capabilities || ['provision', 'list', 'destroy', 'images', ...configuredActions],
};

// ---------- handlers ----------
async function hListImages() {
    if (!SCRIPTS.listImages) return { images: [] };
    return await runScript('listImages', {});
}

async function hListInstances() {
    return {
	instances: [...instances.values()]
	    .filter((r) => r.status !== 'destroyed')
	    .map((r) => ({ id: r.id, status: r.status, name: r.name, imageId: r.imageId })),
    };
}

async function hRegister(body) {
    if (!body || typeof body.imageId !== 'string' || !body.imageId) throw Object.assign(new Error('imageId is required'), { status: 400 });
    if (typeof body.size !== 'string' || !body.size)               throw Object.assign(new Error('size is required'),   { status: 400 });

    const id = 'inst-' + randomId();
    const rec = {
	id, status: 'provisioning', createdAt: Date.now(),
	imageId: body.imageId, size: body.size,
	name: body.name || id, tokenDelivered: false,
	endpoint: DEFAULT_WSS ? { wss: DEFAULT_WSS } : undefined,
    };  
    instances.set(id, rec);
    saveState();

    // Fire-and-forget; state transitions on completion.
    runScript('register', { instanceId: id, config: { imageId: rec.imageId, size: rec.size, name: rec.name } }, {
	onSpawn: (child) => {
	    pendingOps.set(id, child);
	    child.on('close', () => { if (pendingOps.get(id) === child) pendingOps.delete(id); });
	},
    }).then((res) => {
	const r = instances.get(id);
	if (!r || r.status === 'destroyed') return;
	r.status    = res.status || 'ready';
	r.endpoint  = res.endpoint  || (DEFAULT_WSS ? { wss: DEFAULT_WSS } : undefined);
	r.hostInfo  = res.hostInfo  || { hostId: id, displayName: r.name, capabilities: ['exec','fs','serve','peers'] };
	r.token     = res.token     || ('tok-' + randomId());
	saveState();
    }).catch(async (e) => {
	const r = instances.get(id);
	if (!r || r.status === 'destroyed') return;
	// A register timeout does not mean the container failed to come up —
	// register.sh may still be finishing. Reconcile with status.sh: if the
	// backend reports the container is running, mark the record ready
	// instead of failed.
	if (/timed out/i.test(e.message) && SCRIPTS.status) {
	    try {
		const live = await runScript('status', { instanceId: id, config: r }, { timeoutMs: 10000 });
		if (live && (live.status === 'running' || live.status === 'ready')) {
		    r.status   = live.status;
		    r.endpoint = live.endpoint || r.endpoint || (DEFAULT_WSS ? { wss: DEFAULT_WSS } : undefined);
		    r.hostInfo = live.hostInfo || r.hostInfo || { hostId: id, displayName: r.name, capabilities: ['exec','fs','serve','peers'] };
		    r.token    = live.token || r.token || ('tok-' + randomId());
		    saveState();
		    return;
		}
	    } catch (se) { console.warn(`status(${id}) after register timeout: ${se.message}`); }
	}
	r.status = 'failed'; r.failureReason = e.message;
	saveState();
    });

    return { id, status: 'provisioning' };
}

async function hGetInstance(id) {
    const rec = instances.get(id);
    if (!rec || rec.status === 'destroyed') throw Object.assign(new Error('instance not found'), { status: 404 });

    // Live-reconcile: ask the backend unless we're mid-transition or terminal.
    // Failure of the status script never fails the GET — we fall back to cache.

    if (SCRIPTS.status && rec.status !== 'provisioning') {
	try {
	    const live = await runScript('status', { instanceId: id, config: rec }, { timeoutMs: 5000 });
	    if (live && live.status) {
		let changed = false;
		if (live.status !== rec.status) { rec.status = live.status; changed = true; }
		if (live.status === 'destroyed') { rec.destroyedAt = Date.now(); changed = true; }
		if (live.endpoint && JSON.stringify(live.endpoint) !== JSON.stringify(rec.endpoint)) {
		    rec.endpoint = live.endpoint; changed = true;
		}
		if (live.hostInfo && JSON.stringify(live.hostInfo) !== JSON.stringify(rec.hostInfo)) {
		    rec.hostInfo = live.hostInfo; changed = true;
		}
		if (changed) saveState();
	    }
	} catch (e) { console.warn(`status(${id}): ${e.message}`);   }
    }
	
    // NOTE: a 'destroyed' status reported by the status script means the
    // backend container is gone — NOT that the instance record is unknown.
    // Return the record with status 'destroyed' (and a failureReason) so the
    // caller can see what happened instead of a bare 404. Only a genuinely
    // missing record (or an explicit DELETE) yields 404.
    if (rec.status === 'destroyed' && !rec.destroyedAt) {
	rec.destroyedAt = Date.now();
	if (!rec.failureReason) rec.failureReason = 'backend container no longer exists';
	saveState();
    }

    
    const out = { id: rec.id, status: rec.status, name: rec.name };
    if (rec.status === 'ready' || rec.status === 'running') {
	out.endpoint = rec.endpoint;
	out.hostInfo = rec.hostInfo;
	// One-shot token delivery: hand the workbench token off exactly once,
	// then never re-deliver it on subsequent getInstance calls.
	if (!rec.tokenDelivered) { out.token = rec.token; rec.tokenDelivered = true; saveState(); }
    }
    if (rec.failureReason) out.failureReason = rec.failureReason;
    return out;
}

async function hAction(id, action, body) {
    const rec = instances.get(id);
    if (!rec || rec.status === 'destroyed') throw Object.assign(new Error('instance not found'), { status: 404 });
    if (!SCRIPTS[action])                   throw Object.assign(new Error(`action "${action}" not implemented`), { status: 501 });

    const res = await runScript(action, { instanceId: id, config: rec, data: body || {} });
    // Script may return { status, endpoint, hostInfo, token, ... } to update the record.
    if (res.status)   rec.status   = res.status;
    if (res.endpoint) rec.endpoint = res.endpoint;
    if (res.hostInfo) rec.hostInfo = res.hostInfo;
    if (res.token)    rec.token    = res.token;
    saveState();
    return { id, action, ...res };
}

async function hDestroy(id) {
    const rec = instances.get(id);
    if (!rec || rec.status === 'destroyed') throw Object.assign(new Error('instance not found'), { status: 404 });

    // Cancel any in-flight register.
    const pending = pendingOps.get(id);
    if (pending) pending.kill('SIGTERM');

    if (SCRIPTS.destroy) await runScript('destroy', { instanceId: id, config: rec });
    rec.status = 'destroyed';
    saveState();
}

// ---------- router ----------
const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, `http://localhost:${port}`);

    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
    if (pathname === '/.well-known/provisioner' && req.method === 'GET') return send(res, 200, wellKnown);
    if (pathname.startsWith('/v1/') && !authorized(req)) return send(res, 401, { error: 'unauthorized' });

    try {
	if (pathname === '/v1/images'    && req.method === 'GET')  return send(res, 200, await hListImages());
	if (pathname === '/v1/instances' && req.method === 'GET')  return send(res, 200, await hListInstances());
	if (pathname === '/v1/instances' && req.method === 'POST') return send(res, 201, await hRegister(await readBody(req)));

	let m;
	if ((m = pathname.match(/^\/v1\/instances\/([^/]+)$/))) {
	    const id = decodeURIComponent(m[1]);
	    if (req.method === 'GET')    return send(res, 200, await hGetInstance(id));
	    if (req.method === 'DELETE') { await hDestroy(id); return send(res, 204, undefined); }
	}
	if ((m = pathname.match(/^\/v1\/instances\/([^/]+)\/([a-z]+)$/)) && req.method === 'POST') {
	    const id = decodeURIComponent(m[1]);
	    return send(res, 200, await hAction(id, m[2], await readBody(req)));
	}

	send(res, 404, { ok: false, error: 'not found', path: pathname });
    } catch (e) {
	send(res, e.status || 500, { error: e.message || 'internal error' });
    }
});

loadStateSync();
process.on('SIGTERM', () => { server.close(() => process.exit(0)); });
process.on('SIGINT',  () => { server.close(() => process.exit(0)); });

server.listen(port, () => {
    console.log(`${wellKnown.name} on http://localhost:${port}`);
    console.log(`  discovery: http://localhost:${port}/.well-known/provisioner`);
    console.log(`  token:     ${TOKEN}`);
    console.log(`  scripts:   ${Object.keys(SCRIPTS).join(', ') || '(none)'}`);
    console.log(`  actions:   ${configuredActions.join(', ') || '(lifecycle only: register/destroy)'}`);
});
