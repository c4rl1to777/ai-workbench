export interface ServiceKindInfo {
  description: string;
  protocols?: string;
  discovery?: string;
  operations: string[] | string;
  notes?: string;
}

export const SERVICE_KINDS: Record<string, ServiceKindInfo> = {
  host: {
    description: 'aiwb-host REST protocol. Matches a fixed OPERATION_MAP.',
    protocols:
      'HTTP JSON + Bearer auth via Sec-WebSocket-Protocol or Authorization header',
    discovery: 'GET /.well-known/workbench-host',
    operations: [
      'exec.run',
      'files.read',
      'files.write',
      'files.delete',
      'files.mkdir',
      'files.list',
      'workspaces.list',
      'serve.start',
      'serve.list',
      'serve.get',
      'serve.stop',
      'serve.stopAll',
      'peers.list',
      'peers.invite',
      'peers.accept',
      'peers.reject',
      'peers.revoke',
    ],
    notes:
      'Handlers are hardcoded. A service that does not fit — e.g. an HTTP ' +
      'service with custom paths — must be registered as kind "custom".',
  },
  provisioner: {
    description: 'Provisioner REST protocol. Spins up remote instances.',
    discovery: 'GET /.well-known/provisioner',
    operations: [
      'provisionInstance',
      'getInstance',
      'destroyInstance',
      'listImages',
    ],
  },
  'provisioned-host': {
    description: 'A host provisioned by provisioner. Same operations as host.',
    operations: '(same as host)',
    notes: 'Registered automatically by provisionHost. Do not register manually.',
  },
  custom: {
    description:
      'User-defined operation map. Each operation declares method + path.',
    operations: '(from service.operations)',
    notes:
      'Use this when a service does not conform to host/provisioner. Provide ' +
      'an operations map on registration. Each operation is ' +
      '{ method, path, op?, query?, bodyFrom? }. `op` is injected into POST ' +
      'body as {op: "<name>", ...args} — useful for RPC-style servers ' +
      '(e.g. hauki-vmd). Path supports {arg} interpolation. `query` lists ' +
      'arg names appended as query params; `bodyFrom` names the arg whose ' +
      'value becomes the whole POST body. Bearer auth is attached when the ' +
      'service has a stored token. When `operations` is omitted, ' +
      'capabilities is derived from the operation names.',
  },
};

export function listServiceKinds(): Record<string, ServiceKindInfo> {
  return SERVICE_KINDS;
}