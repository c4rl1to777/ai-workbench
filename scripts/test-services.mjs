#!/usr/bin/env node
// Smoke test for the service registry HTTP layer against mock-host.
// Usage: node scripts/test-services.mjs [port]
import http from 'node:http';

const port = Number(process.argv[2] || 7777);
const base = `http://localhost:${port}`;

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
