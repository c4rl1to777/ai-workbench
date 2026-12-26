#!/usr/bin/env node
// Smoke test for the service registry HTTP layer against mock-host.
// Usage: node scripts/test-services.mjs [port]
import http from 'node:http';
import { WebSocket } from 'ws';

const port = Number(process.argv[2] || 7777);
const base = `http://localhost:${port}`;
const wssPort = Number(process.argv[3] || 17778);
const wssUrl = `ws://127.0.0.1:${wssPort}/ws`;
const WSS_TOKEN = process.env.MOCK_TOKEN || 'test-token';
const provPort = Number(process.argv[4] || 17779);
const provBase = `http://localhost:${provPort}`;
const PROV_TOKEN = process.env.MOCK_PROVISIONER_TOKEN || 'prov-token';

function request(method, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      `${base}${path}`,
      {
        method,
        headers: {
          Accept: 'application/json',
          ...(data ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
      },
      (res) => {
        let buf = '';
        res.on('data', (c) => (buf += c));
        res.on('end', () => {
          let parsed = null;
          try {
            parsed = buf ? JSON.parse(buf) : null;
          } catch {
            parsed = buf;
          }
          resolve({ status: res.statusCode, data: parsed });
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function openWssClient(url, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, ['bearer', token]);
    const pending = new Map();
    let counter = 0;
    let settled = false;
    const openTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('openWssClient timeout (5s, no open)'));
    }, 5000);
    ws.addEventListener('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(openTimer);
      resolve({
        ws,
        call(method, path, body) {
          const id = `req-${++counter}`;
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error('timeout')), 5000);
            pending.set(id, { res, rej, timer, chunks: [] });
            ws.send(JSON.stringify({ id, method, path, body }));
          });
        },
        close() {
          ws.close();
        },
      });
    });
    ws.addEventListener('close', (ev) => {
      if (settled) return;
      settled = true;
      clearTimeout(openTimer);
      reject(
        new Error(
          `openWssClient closed before open: code=${ev.code} reason=${ev.reason}`,
        ),
      );
    });
    ws.addEventListener('error', (ev) => {
      if (settled) return;
      settled = true;
      clearTimeout(openTimer);
      reject(
        new Error(
          'openWssClient error: ' + (ev?.message || 'wss connect failed'),
        ),
      );
    });
    ws.addEventListener('message', (ev) => {
      const frame = JSON.parse(String(ev.data));
      const p = pending.get(frame.id);
      if (!p) return;
      if (typeof frame.chunk === 'string') {
        p.chunks.push(frame.chunk);
        if (frame.final === true) {
          clearTimeout(p.timer);
          pending.delete(frame.id);
          p.res({ status: 200, body: p.chunks.join('') });
        }
        return;
      }
      if (frame.final === true && p.chunks.length > 0) {
        clearTimeout(p.timer);
        pending.delete(frame.id);
        p.res({ status: 200, body: p.chunks.join('') });
        return;
      }
      clearTimeout(p.timer);
      pending.delete(frame.id);
      p.res({ status: frame.status, body: frame.body });
    });
  });
}

async function runWssTests() {
  const out = [];
  const check = (name, cond, detail) => {
    out.push({ name, ok: !!cond, detail });
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  };

  try {
    const c = await openWssClient(wssUrl, WSS_TOKEN);
    const wk = await c.call('GET', '/.well-known/workbench-host');
    check('wss well-known 200', wk.status === 200, `status=${wk.status}`);
    const wkDoc = JSON.parse(wk.body);
    check('wss well-known protocolVersion', wkDoc.protocolVersion === 'v1');

    const exec = await c.call('POST', '/v1/workspaces/smoke/exec', {
      command: 'echo',
      args: ['hi'],
    });
    check('wss exec 200', exec.status === 200);
    check('wss exec stdout', JSON.parse(exec.body).stdout.includes('echo hi'));

    const files = await c.call('POST', '/v1/workspaces/smoke/files/list', {});
    check('wss files.list 200', files.status === 200);
    check('wss files.list entries', Array.isArray(JSON.parse(files.body).entries));

    const stream = await c.call('GET', '/v1/stream');
    check('wss streaming concatenated', stream.body === 'hello streaming world', stream.body);

    const notFound = await c.call('GET', '/nope');
    check('wss 404 on unknown path', notFound.status === 404);

    c.close();

    // Bad token: server closes with 4401.
    let badTokenClosed = false;
    await new Promise((resolve) => {
      const ws = new WebSocket(wssUrl, ['bearer', 'wrong-token']);
      ws.addEventListener('close', (ev) => {
        badTokenClosed = ev.code === 4401;
        resolve();
      });
      ws.addEventListener('error', () => resolve());
    });
    check('wss bad token rejected', badTokenClosed);

    // Connection refused.
    let refused = false;
    await new Promise((resolve) => {
      const ws = new WebSocket('ws://127.0.0.1:1/ws', ['bearer', WSS_TOKEN]);
      ws.addEventListener('error', () => {
        refused = true;
        resolve();
      });
      ws.addEventListener('close', () => resolve());
    });
    check('wss connection refused', refused);
  } catch (e) {
    check('wss tests ran', false, e instanceof Error ? e.message : String(e));
  }

  return out;
}

function provRequest(method, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      `${provBase}${path}`,
      {
        method,
        headers: {
          Accept: 'application/json',
          ...(data ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
      },
      (res) => {
        let buf = '';
        res.on('data', (c) => (buf += c));
        res.on('end', () => {
          let parsed = null;
          try {
            parsed = buf ? JSON.parse(buf) : null;
          } catch {
            parsed = buf;
          }
          resolve({ status: res.statusCode, data: parsed });
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function runProvisionTests() {
  const out = [];
  const check = (name, cond, detail) => {
    out.push({ name, ok: !!cond, detail });
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  };
  const auth = { Authorization: `Bearer ${PROV_TOKEN}` };

  try {
    const wk = await provRequest('GET', '/.well-known/provisioner');
    check('provisioner well-known 200', wk.status === 200);
    check(
      'provisioner advertises provision capability',
      Array.isArray(wk.data?.capabilities) &&
        wk.data.capabilities.includes('provision'),
    );

    const unauth = await provRequest('GET', '/v1/images');
    check('provisioner rejects unauthenticated', unauth.status === 401);

    const images = await provRequest('GET', '/v1/images', undefined, auth);
    check('provisioner listImages 200', images.status === 200);
    check(
      'provisioner listImages returns debian-12',
      Array.isArray(images.data?.images) &&
        images.data.images.some((i) => i.id === 'debian-12'),
    );

    const created = await provRequest(
      'POST',
      '/v1/instances',
      { imageId: 'debian-12', size: 'small', name: 'test-inst' },
      auth,
    );
    check('provisionInstance 201', created.status === 201);
    const instanceId = created.data?.id;
    check('provisionInstance returns id', typeof instanceId === 'string');
    check(
      'provisionInstance status provisioning',
      created.data?.status === 'provisioning',
    );

    // Poll until ready.
    let ready = null;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const got = await provRequest(
        'GET',
        `/v1/instances/${instanceId}`,
        undefined,
        auth,
      );
      if (got.data?.status === 'ready') {
        ready = got.data;
        break;
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    check('instance becomes ready', ready !== null);
    check(
      'ready instance has wss endpoint',
      typeof ready?.endpoint?.wss === 'string',
    );
    check('ready instance delivers token once', typeof ready?.token === 'string');

    const second = await provRequest(
      'GET',
      `/v1/instances/${instanceId}`,
      undefined,
      auth,
    );
    check(
      'token not re-delivered on subsequent GET',
      second.data?.token === undefined,
    );

    const destroyed = await provRequest(
      'DELETE',
      `/v1/instances/${instanceId}`,
      undefined,
      auth,
    );
    check('destroyInstance 204', destroyed.status === 204);

    const gone = await provRequest(
      'GET',
      `/v1/instances/${instanceId}`,
      undefined,
      auth,
    );
    check('destroyed instance 404', gone.status === 404);

    // --- full provision -> exec -> destroy cycle over wss ---
    const cycleCreated = await provRequest(
      'POST',
      '/v1/instances',
      { imageId: 'debian-12', size: 'small', name: 'cycle-inst' },
      auth,
    );
    const cycleId = cycleCreated.data?.id;
    check('cycle: provisionInstance returns id', typeof cycleId === 'string');
    let cycleReady = null;
    const cycleDeadline = Date.now() + 10_000;
    while (Date.now() < cycleDeadline) {
      const got = await provRequest(
        'GET',
        `/v1/instances/${cycleId}`,
        undefined,
        auth,
      );
      if (got.data?.status === 'ready') {
        cycleReady = got.data;
        break;
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    check('cycle: instance ready', cycleReady !== null);
    check(
      'cycle: ready instance has wss endpoint',
      typeof cycleReady?.endpoint?.wss === 'string',
    );
    check(
      'cycle: ready instance delivers token',
      typeof cycleReady?.token === 'string',
    );
    if (cycleReady?.endpoint?.wss && cycleReady?.token) {
      try {
        const c = await openWssClient(cycleReady.endpoint.wss, cycleReady.token);
        const exec = await c.call('POST', '/v1/workspaces/smoke/exec', {
          command: 'echo',
          args: ['hi'],
        });
        check('cycle: exec over provisioned wss 200', exec.status === 200);
        check(
          'cycle: exec stdout',
          JSON.parse(exec.body).stdout.includes('echo hi'),
        );
        c.close();
      } catch (e) {
        check(
          'cycle: exec over provisioned wss',
          false,
          e instanceof Error ? e.message : String(e),
        );
      }
    }
    const cycleDestroyed = await provRequest(
      'DELETE',
      `/v1/instances/${cycleId}`,
      undefined,
      auth,
    );
    check('cycle: destroyInstance 204', cycleDestroyed.status === 204);
    const cycleGone = await provRequest(
      'GET',
      `/v1/instances/${cycleId}`,
      undefined,
      auth,
    );
    check('cycle: destroyed instance 404', cycleGone.status === 404);
  } catch (e) {
    check('provision tests ran', false, e instanceof Error ? e.message : String(e));
  }

  return out;
}

async function main() {
  const results = [];
  const check = (name, cond, detail) => {
    results.push({ name, ok: !!cond, detail });
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  };

  try {
    const wk = await request('GET', '/.well-known/hauki.json');
    check('well-known 200', wk.status === 200, `status=${wk.status}`);
    check('well-known has name', wk.data && typeof wk.data.name === 'string');
    check(
      'well-known has capabilities',
      Array.isArray(wk.data?.capabilities) && wk.data.capabilities.length > 0,
    );

    const ping = await request('GET', '/ping');
    check('ping 200', ping.status === 200 && ping.data?.ok === true);

    const echo = await request(
      'POST',
      '/echo',
      { hello: 'world' },
      { Authorization: 'Bearer test-token' },
    );
    check('echo 200', echo.status === 200 && echo.data?.ok === true);
    check('echo roundtrip', echo.data?.echo?.hello === 'world');
    check('echo auth header', echo.data?.auth === 'Bearer test-token');

    const missing = await request('GET', '/does-not-exist');
    check('404 on unknown path', missing.status === 404);

    // --- wss:// transport tests ---
    const wssResults = await runWssTests();
    for (const r of wssResults) results.push(r);

    // --- provisioner tests ---
    const provResults = await runProvisionTests();
    for (const r of provResults) results.push(r);
  } catch (e) {
    console.error('test error:', e instanceof Error ? e.message : e);
    process.exitCode = 1;
    return;
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exitCode = 1;
}

main();
