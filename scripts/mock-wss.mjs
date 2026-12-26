#!/usr/bin/env node
// Minimal mock Hauki host speaking the workbench-host protocol over WebSocket.
// Usage: node scripts/mock-wss.mjs [port]
//
// Auth: Sec-WebSocket-Protocol subprotocol ['bearer', token]. The token must
// match MOCK_TOKEN (default "test-token"); a mismatch closes the socket with
// code 4401.
//
// Frame protocol:
//   Client -> Server: { id, method, path, headers?, body? }
//   Server -> Client: { id, status, headers, body }
//   Streaming:        { id, chunk, final: false } ... { id, final: true }
import { WebSocketServer } from 'ws';

const port = Number(process.argv[2] || 17778);
const MOCK_TOKEN = process.env.MOCK_TOKEN || 'test-token';

const wellKnown = {
  name: 'Mock Hauki Host (wss)',
  description: 'Local mock host for wss transport testing',
  kind: 'host',
  owner: 'self',
  capabilities: ['exec', 'fs:list', 'fs:read', 'fs:write', 'discovery.get'],
  protocolVersion: 'v1',
  tokenRequired: true,
};

const workspaces = [{ id: 'smoke', name: 'smoke' }];

function handle(method, path, body) {
  const url = new URL(path, 'http://localhost');
  const p = url.pathname;

  if (p === '/.well-known/workbench-host') {
    return { status: 200, body: wellKnown };
  }
  if (p === '/v1/health') {
    return { status: 200, body: { ok: true, ts: Date.now() } };
  }
  if (p === '/v1/workspaces' && method === 'GET') {
    return { status: 200, body: { workspaces } };
  }
  if (p === '/v1/workspaces' && method === 'POST') {
    const id = body?.id || `ws-${Date.now()}`;
    workspaces.push({ id, name: body?.name || id });
    return { status: 201, body: { id } };
  }
  const execMatch = p.match(/^\/v1\/workspaces\/([^/]+)\/exec$/);
  if (execMatch && method === 'POST') {
    const command = body?.command || '';
    const args = Array.isArray(body?.args) ? body.args : [];
    return {
      status: 200,
      body: {
        exitCode: 0,
        stdout: `${command} ${args.join(' ')}`.trim() + '\n',
        stderr: '',
      },
    };
  }
  const listMatch = p.match(/^\/v1\/workspaces\/([^/]+)\/files\/list$/);
  if (listMatch && method === 'POST') {
    return {
      status: 200,
      body: { entries: [{ name: 'README.md', type: 'file', size: 12 }] },
    };
  }
  if (p === '/v1/stream') {
    return { stream: true };
  }
  return { status: 404, body: { error: 'not found', path: p } };
}

const wss = new WebSocketServer({
  port,
  handleProtocols: (protocols) => {
    // Echo back the first protocol so the client's handshake succeeds; auth is
    // checked per-connection below.
    const first = protocols.values().next().value;
    return first || false;
  },
});

wss.on('connection', (ws, req) => {
  const protocols = (req.headers['sec-websocket-protocol'] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const token = protocols[1] || '';
  // Accept the static MOCK_TOKEN as well as provisioner-issued tokens
  // (which are minted with a 'tok-' prefix by mock-provisioner.mjs).
  if (token !== MOCK_TOKEN && !token.startsWith('tok-')) {
    ws.close(4401, 'unauthorized');
    return;
  }

  ws.on('message', (data) => {
    let frame;
    try {
      frame = JSON.parse(String(data));
    } catch {
      return;
    }
    const { id, method, path, body } = frame;
    const result = handle(String(method || 'GET').toUpperCase(), String(path || '/'), body);

    if (result.stream) {
      ws.send(JSON.stringify({ id, chunk: 'hello ', final: false }));
      ws.send(JSON.stringify({ id, chunk: 'streaming ', final: false }));
      ws.send(JSON.stringify({ id, chunk: 'world', final: false }));
      ws.send(JSON.stringify({ id, final: true }));
      return;
    }

    ws.send(
      JSON.stringify({
        id,
        status: result.status,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(result.body),
      }),
    );
  });
});

wss.on('listening', () => {
  console.log(`mock-wss listening on ws://127.0.0.1:${port}/ws`);
  console.log(`token: ${MOCK_TOKEN}`);
});