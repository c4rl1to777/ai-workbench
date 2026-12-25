#!/usr/bin/env node
// Minimal mock Hauki host for local testing of the service registry.
// Usage: node scripts/mock-host.mjs [port]
import http from 'node:http';

const port = Number(process.argv[2] || 7777);

const wellKnown = {
  name: 'Mock Hauki Host',
  description: 'Local mock host for service registry testing',
  kind: 'host',
  owner: 'self',
  capabilities: ['echo', 'files', 'ping'],
  protocolVersion: '1.0.0',
  tokenRequired: false,
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  const path = url.pathname;

  const send = (status, body) => {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    });
    res.end(payload);
  };

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    });
    res.end();
    return;
  }

  if (path === '/.well-known/hauki.json') {
    send(200, wellKnown);
    return;
  }

  if (path === '/ping') {
    send(200, { ok: true, ts: Date.now() });
    return;
  }

  if (path === '/echo' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let parsed = null;
      try {
        parsed = body ? JSON.parse(body) : null;
      } catch {
        parsed = body;
      }
      send(200, {
        ok: true,
        echo: parsed,
        auth: req.headers['authorization'] || null,
      });
    });
    return;
  }

  send(404, { ok: false, error: 'not found', path });
});

server.listen(port, () => {
  console.log(`mock-host listening on http://localhost:${port}`);
  console.log(`well-known: http://localhost:${port}/.well-known/hauki.json`);
});
