#!/usr/bin/env node
// Minimal mock provisioner for local testing of the provisioner flow.
// Usage: node scripts/mock-provisioner.mjs [port]
import http from 'node:http';
import crypto from 'node:crypto';

const port = Number(process.argv[2] || 17779);
const TOKEN = process.env.MOCK_PROVISIONER_TOKEN || 'prov-token';
const WSS_ENDPOINT = process.env.MOCK_WSS_ENDPOINT || 'ws://127.0.0.1:17778/ws';
const READY_DELAY_MS = Number(process.env.MOCK_PROVISIONER_READY_MS || 1500);

const wellKnown = {
  version: '1.0.0',
  protocolVersion: 'v1',
  id: 'mock-prov',
  name: 'Mock Provisioner',
  description: 'Local mock provisioner for testing',
  owner: { displayName: 'test' },
  capabilities: ['provision', 'list', 'destroy', 'images'],
};

const images = [
  {
    id: 'debian-12',
    name: 'Debian 12',
    minCpu: 1,
    minMemMb: 512,
    costPerHour: 0.02,
  },
];

/** @type {Map<string, any>} */
const instances = new Map();

function randomId() {
  return crypto.randomBytes(6).toString('hex');
}

function send(res, status, body) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve) => {
    let buf = '';
    req.on('data', (c) => (buf += c));
    req.on('end', () => {
      if (!buf) return resolve(null);
      try {
        resolve(JSON.parse(buf));
      } catch {
        resolve(buf);
      }
    });
  });
}

function authorized(req) {
  const h = req.headers['authorization'] || '';
  return h === `Bearer ${TOKEN}`;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  const path = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    });
    res.end();
    return;
  }

  // Public discovery endpoint — no auth.
  if (path === '/.well-known/provisioner' && req.method === 'GET') {
    send(res, 200, wellKnown);
    return;
  }

  // Everything under /v1 requires bearer auth.
  if (path.startsWith('/v1/')) {
    if (!authorized(req)) {
      send(res, 401, { error: 'unauthorized' });
      return;
    }
  }

  if (path === '/v1/images' && req.method === 'GET') {
    send(res, 200, { images });
    return;
  }

  if (path === '/v1/instances' && req.method === 'POST') {
    const body = (await readBody(req)) || {};
    if (typeof body.imageId !== 'string' || body.imageId.length === 0) {
      send(res, 400, { error: 'imageId is required' });
      return;
    }
    if (typeof body.size !== 'string' || body.size.length === 0) {
      send(res, 400, { error: 'size is required' });
      return;
    }
    const id = 'inst-' + randomId();
    const record = {
      id,
      status: 'provisioning',
      createdAt: Date.now(),
      imageId: body.imageId,
      size: body.size,
      name: body.name || id,
      tokenDelivered: false,
    };
    instances.set(id, record);
    setTimeout(() => {
      const rec = instances.get(id);
      if (!rec || rec.status === 'destroyed') return;
      rec.status = 'ready';
      rec.endpoint = { wss: WSS_ENDPOINT };
      rec.token = 'tok-' + randomId();
      rec.hostInfo = {
        hostId: 'mock-host-' + id,
        displayName: rec.name,
        capabilities: ['exec', 'fs', 'serve', 'peers'],
      };
    }, READY_DELAY_MS);
    send(res, 201, { id, status: 'provisioning' });
    return;
  }

  const instMatch = path.match(/^\/v1\/instances\/([^/]+)$/);
  if (instMatch) {
    const id = decodeURIComponent(instMatch[1]);
    const rec = instances.get(id);
    if (req.method === 'GET') {
      if (!rec || rec.status === 'destroyed') {
        send(res, 404, { error: 'instance not found' });
        return;
      }
      const out = {
        id: rec.id,
        status: rec.status,
        name: rec.name,
      };
      if (rec.status === 'ready') {
        out.endpoint = rec.endpoint;
        out.hostInfo = rec.hostInfo;
        // Token is delivered ONCE on the first GET after ready.
        if (!rec.tokenDelivered) {
          out.token = rec.token;
          rec.tokenDelivered = true;
        }
      }
      if (rec.failureReason) out.failureReason = rec.failureReason;
      send(res, 200, out);
      return;
    }
    if (req.method === 'DELETE') {
      if (!rec || rec.status === 'destroyed') {
        send(res, 404, { error: 'instance not found' });
        return;
      }
      rec.status = 'destroyed';
      send(res, 204, undefined);
      return;
    }
  }

  send(res, 404, { ok: false, error: 'not found', path });
});

server.listen(port, () => {
  console.log(`mock-provisioner listening on http://localhost:${port}`);
  console.log(`well-known: http://localhost:${port}/.well-known/provisioner`);
  console.log(`token: ${TOKEN}`);
});