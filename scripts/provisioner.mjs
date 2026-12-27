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
    // Reconcile any record stuck in 'provisioning' (e.g. register.sh died
    // without a close event) so it doesn't stay stuck forever. Also
    // re-check records marked 'destroyed' — a transient status.sh failure
    // can poison a live container's record as destroyed, which is the
    // "blank slate mid-provisioning says destroyed though it's running"
    // symptom. If the backend reports the container alive, flip it back.
    if (SCRIPTS.status) {
	for (const rec of instances.values()) {
	    if (rec.status !== 'provisioning' && rec.status !== 'destroyed') continue;
	    try {
		const live = await runScript('status', { instanceId: rec.id, config: rec }, { timeoutMs: 5000 });
		if (live && live.status && live.status !== 'provisioning' && live.status !== 'unknown') {
		    if (rec.status === 'destroyed' && live.status !== 'destroyed') {
			rec.status = live.status;
			delete rec.destroyedAt;
			delete rec.failureReason;
		    } else if (rec.status !== 'destroyed' && live.status !== rec.status) {
			rec.status = live.status;
		    }
		    if (live.endpoint) rec.endpoint = live.endpoint;
		    if (live.hostInfo) rec.hostInfo = live.hostInfo;
		    if (live.token)    rec.token    = live.token;
		    if (live.failureReason) rec.failureReason = live.failureReason;
		    saveState();
		}
	    } catch { /* status script unavailable — leave as-is */ }
	}
    }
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
    // Do NOT seed the record with DEFAULT_WSS (the mock endpoint). The
    // endpoint is populated by register.sh / status.sh from the real
    // container IP; seeding it here is how 127.0.0.1:17778 ended up on a
    // live container record.
    const rec = {
	id, status: 'provisioning', createdAt: Date.now(),
	imageId: body.imageId, size: body.size,
	name: body.name || id, tokenDelivered: false,
    };
    instances.set(id, rec);
    saveState();

    // Reject a duplicate name up front. register.sh deletes any existing
    // container with the same name before launching, so two concurrent
    // provisions with the same name race: the second deletes the first's
    // container mid-create and both end up failing with "Instance is busy
    // running a create operation" / "already exists". Refuse the second
    // request instead of letting it clobber the first.
    for (const other of instances.values()) {
	if (other.id === id) continue;
	if (other.status === 'destroyed' || other.status === 'failed') continue;
	if (other.name === rec.name) {
	    instances.delete(id);
	    throw Object.assign(
		new Error(`instance name "${rec.name}" is already in use by ${other.id} (status: ${other.status})`),
		{ status: 409 },
	    );
	}
    }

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
	r.endpoint  = res.endpoint  || r.endpoint;
	r.hostInfo  = res.hostInfo  || { hostId: id, displayName: r.name, capabilities: ['exec.run','files.read','files.write','files.list','serve.start','peers.list'] };
	r.token     = res.token     || ('tok-' + randomId());
	if (res.failureReason) r.failureReason = res.failureReason;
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
		    r.endpoint = live.endpoint || r.endpoint;
		    r.hostInfo = live.hostInfo || r.hostInfo || { hostId: id, displayName: r.name, capabilities: ['exec.run','files.read','files.write','files.list','serve.start','peers.list'] };
		    r.token    = live.token || r.token || ('tok-' + randomId());
		    if (live.failureReason) r.failureReason = live.failureReason;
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
    if (!rec) throw Object.assign(new Error('instance not found'), { status: 404 });
    // NOTE: a record whose status is 'destroyed' is still returned (with
    // status 'destroyed' and a failureReason) so the caller can see what
    // happened instead of a bare 404. Only a genuinely missing record yields
    // 404. The status.sh reconcile below may also flip a stale 'destroyed'
    // record back to 'running' if the backend container is actually alive.

    // Live-reconcile: ask the backend unless we're mid-transition or terminal.
    // Failure of the status script never fails the GET — we fall back to cache.

    // Reconcile on every GET — including records stuck in 'provisioning'
    // (a register.sh that died without a close event would otherwise never
    // reconcile). Failure of the status script never fails the GET.
    if (SCRIPTS.status) {
	try {
	    const live = await runScript('status', { instanceId: id, config: rec }, { timeoutMs: 5000 });
	    if (live && live.status) {
		let changed = false;
		// A record we already marked 'destroyed' must NOT be resurrected to
		// 'running' by a stale status.sh read — that is how a destroyed
		// record flipped back to running while the container was actually
		// gone (or vice versa). Only trust status.sh to move a record OUT of
		// 'destroyed' if the backend genuinely reports the container alive
		// AND we never recorded a destroy; otherwise keep 'destroyed'.
		if (rec.status === 'destroyed' && live.status !== 'destroyed') {
		    // Backend says the container is still alive after we marked it
		    // destroyed — that is the "chat says removed, lxc ls still
		    // shows it" bug. Do not silently flip back; surface it.
		    rec.failureReason =
			`record marked destroyed but backend reports "${live.status}" — container may still exist`;
		    changed = true;
		} else if (live.status !== rec.status) {
		    rec.status = live.status; changed = true;
		}
		if (live.status === 'destroyed' && !rec.destroyedAt) {
		    rec.destroyedAt = Date.now(); changed = true;
		}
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

    // A record that was marked 'destroyed' by an earlier reconcile (e.g. a
    // transient status.sh failure that reported "destroyed" while the
    // container was actually still running) must be re-checked against the
    // backend on every GET. If the container is genuinely alive, flip the
    // record back to its live status and clear the stale destroyedAt /
    // failureReason so the workbench stops showing "destroyed" for a running
    // container. This is the "blank slate mid-provisioning says destroyed
    // though it's running" symptom: the record was poisoned by a bad read.
    if (rec.status === 'destroyed' && SCRIPTS.status) {
	try {
	    const live = await runScript('status', { instanceId: id, config: rec }, { timeoutMs: 5000 });
	    if (live && live.status && live.status !== 'destroyed' && live.status !== 'unknown') {
		rec.status = live.status;
		delete rec.destroyedAt;
		delete rec.failureReason;
		if (live.endpoint) rec.endpoint = live.endpoint;
		if (live.hostInfo) rec.hostInfo = live.hostInfo;
		saveState();
	    }
	} catch { /* status unavailable — keep destroyed */ }
    }

    
    const out = { id: rec.id, status: rec.status, name: rec.name };
    if (rec.status === 'ready' || rec.status === 'running' || rec.status === 'degraded') {
	out.endpoint = rec.endpoint;
	out.hostInfo = rec.hostInfo;
	// Token delivery: ALWAYS include the token while the record is ready.
	// The old one-shot gate (tokenDelivered) was racy with the workbench's
	// 2s getInstance poll: the first poll that saw status 'ready' consumed
	// the token, but if that response was lost/retried (or the poll loop
	// discarded it) the token was gone forever and the workbench stored no
	// bearer token — the "service has no bearer token stored" 401. The token
	// is already persisted server-side in rec.token and the workbench stores
	// it in IDB settings, so re-delivering it on every getInstance is safe
	// and idempotent. Keep tokenDelivered as a best-effort flag for
	// diagnostics only; never gate delivery on it.
	if (typeof rec.token === 'string' && rec.token.length > 0) {
	    out.token = rec.token;
	    if (!rec.tokenDelivered) { rec.tokenDelivered = true; saveState(); }
	}
    }
    // Surface the endpoint/hostInfo even for a 'provisioning' record so the
    // workbench can see the container IP as soon as status.sh reports it.
    if (rec.status === 'provisioning') {
	if (rec.endpoint) out.endpoint = rec.endpoint;
	if (rec.hostInfo) out.hostInfo = rec.hostInfo;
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

    // Cancel any in-flight register and wait for the LXC create to settle
    // before deleting — otherwise `lxc delete --force` races with an
    // in-flight `lxc launch` and leaves duplicate-instance pileup. The
    // register.sh retry loop can take a while to unwind, so give it a
    // longer grace than the old 5s before escalating to SIGKILL.
    const pending = pendingOps.get(id);
    if (pending) {
	pending.kill('SIGTERM');
	await new Promise((resolve) => {
	    const t = setTimeout(() => { try { pending.kill('SIGKILL'); } catch {} resolve(); }, 15000);
	    pending.once('close', () => { clearTimeout(t); resolve(); });
	});
    }

    // Even after the child exits, the LXC daemon may still be finishing the
    // create operation it started. Poll until the instance is no longer
    // "busy running a create operation" (or is gone) before issuing the
    // delete, so destroy.sh does not race the create and leave the container
    // alive while the record is marked destroyed.
    if (SCRIPTS.status) {
	for (let i = 0; i < 15; i += 1) {
	    try {
		const live = await runScript('status', { instanceId: id, config: rec }, { timeoutMs: 5000 });
		if (!live || live.status === 'destroyed' || live.status === 'stopped') break;
	    } catch { /* status unavailable — proceed */ }
	    await new Promise((r) => setTimeout(r, 1000));
	}
    }

    // The register.sh child may have been killed mid-`lxc launch`, leaving
    // the container in a "busy running a create operation" state on the LXC
    // side. Retry destroy a few times with a short backoff so the create
    // settles before we give up — otherwise the container survives while the
    // record is marked destroyed (the exact "chat says removed, lxc ls still
    // shows it running" symptom).
    let lastErr = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
	if (!SCRIPTS.destroy) break;
	try {
	    await runScript('destroy', { instanceId: id, config: rec });
	    lastErr = null;
	    break;
	} catch (e) {
	    lastErr = e;
	    if (!/busy running a create operation|already exists/i.test(e.message || '')) break;
	    await new Promise((r) => setTimeout(r, 2000));
	}
    }
    if (lastErr) {
	// Do NOT mark the record destroyed when the backend container is still
	// alive — that is what made the chat claim "removed" while `lxc ls`
	// still showed the container running. Surface the failure instead.
	rec.status = 'failed';
	rec.failureReason = 'destroy failed: ' + lastErr.message;
	saveState();
	throw Object.assign(new Error(rec.failureReason), { status: 500 });
    }
    rec.status = 'destroyed';
    rec.destroyedAt = Date.now();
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
