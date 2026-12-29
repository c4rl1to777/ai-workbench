import type OpenAI from 'openai';
import { SandboxManifestSchema } from '../sandbox/manifest';
import { registry } from '../sandbox/registry';
import { queue } from '../sandbox/queue';
import { serviceRegistry } from '../services/registry';
import {
  callService as callServiceOp,
  discoverService,
  listOperations,
  listProvisionerOperations,
  requiresWorkspace,
  getServiceCallTrace,
  probeServeUrl,
  probeServeViaProxy,
} from '../services/call';
import { listServiceKinds } from '../services/kinds';
import { getSettings, setSettings } from '../shared/settings';
import { getChat, listChats } from '../shared/chat-store';
import type { ChatRecord } from '../shared/types';
import {
  getSandboxApiSurface,
  KNOWN_CTX_NAMESPACES,
  KNOWN_CTX_METHODS,
  KNOWN_CTX_NAMESPACE_METHODS,
  KNOWN_CTX_PROPERTIES,
  CTX_NAMESPACE_METHOD_LIST,
  suggestClosest,
} from '../sandbox/api-surface';

export interface ToolHandler {
  (args: Record<string, unknown>): Promise<{ ok: boolean; data?: unknown; error?: string }>;
}

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  handler: ToolHandler;
}

const MAX_SCRIPT_BYTES = 50 * 1024;
const MAX_OPFS_READ_BYTES = 8192;

async function getOpfsRoot(): Promise<FileSystemDirectoryHandle> {
  const nav = navigator as Navigator & {
    storage?: { getDirectory?: () => Promise<FileSystemDirectoryHandle> };
  };
  if (!nav.storage || typeof nav.storage.getDirectory !== 'function') {
    throw new Error('OPFS unavailable');
  }
  return nav.storage.getDirectory();
}

function splitPath(path: string): string[] {
  return path.split('/').filter((p) => p.length > 0);
}

async function resolveDir(
  root: FileSystemDirectoryHandle,
  parts: string[],
): Promise<FileSystemDirectoryHandle> {
  let dir = root;
  for (const part of parts) {
    dir = await dir.getDirectoryHandle(part);
  }
  return dir;
}

const listSandboxesHandler: ToolHandler = async () => {
  try {
    const sandboxes = await registry.list();
    return {
      ok: true,
      data: sandboxes.map((s) => ({
        id: s.id,
        name: s.name,
        version: s.version,
        description: s.description,
        permissions: s.permissions,
      })),
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const getSandboxHandler: ToolHandler = async (args) => {
  try {
    const { id } = (args ?? {}) as { id?: unknown };
    if (typeof id !== 'string' || id.length === 0) {
      return { ok: false, error: 'id is required and must be a non-empty string' };
    }
    const sb = await registry.get(id);
    if (!sb) {
      return { ok: false, error: 'sandbox not found: ' + id };
    }
    let script: string | null = null;
    try {
      script = await registry.getScript(sb.id, sb.version);
    } catch {
      /* leave null */
    }
    const scriptPreview = script ? script.slice(0, 4000) : null;
    return {
      ok: true,
      data: {
        ...sb,
        script: scriptPreview,
        scriptTruncated: script ? script.length > 4000 : false,
      },
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const mountLocalFolderHandler: ToolHandler = async () => {
  return {
    ok: false,
    error: 'not_available_via_tool',
    hint:
      'Ask the user to mount a folder via the Files drawer, then use ' +
      'listOPFSFiles("local") to see its contents.',
  } as { ok: boolean; data?: unknown; error?: string };
};

const copyLocalToOPFSHandler: ToolHandler = async () => {
  return {
    ok: false,
    error: 'not_available_via_tool',
    hint:
      'User should use Files drawer to copy files. Then call listOPFSFiles to verify.',
  } as { ok: boolean; data?: unknown; error?: string };
};

const listOPFSFilesHandler: ToolHandler = async (args) => {
  try {
    const { path } = (args ?? {}) as { path?: unknown };
    if (typeof path !== 'string') {
      return { ok: false, error: 'path is required and must be a string' };
    }
    const root = await getOpfsRoot();
    const parts = splitPath(path);
    let dir: FileSystemDirectoryHandle;
    try {
      dir = await resolveDir(root, parts);
    } catch (e) {
      const name = e instanceof Error ? e.name : '';
      if (name === 'NotFoundError') {
        return { ok: false, error: 'path not found: ' + path };
      }
      throw e;
    }
    const entries: { name: string; kind: 'file' | 'directory'; path: string }[] = [];
    const prefix = parts.length > 0 ? parts.join('/') + '/' : '';
    for await (const [name, handle] of (dir as any).entries()) {
      entries.push({
        name,
        kind: handle.kind === 'directory' ? 'directory' : 'file',
        path: prefix + name,
      });
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    return { ok: true, data: entries };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const readOPFSFileHandler: ToolHandler = async (args) => {
  try {
    const { path, maxBytes } = (args ?? {}) as {
      path?: unknown;
      maxBytes?: unknown;
    };
    if (typeof path !== 'string' || path.length === 0) {
      return { ok: false, error: 'path is required and must be a non-empty string' };
    }
    const limit =
      typeof maxBytes === 'number' && maxBytes > 0
        ? Math.floor(maxBytes)
        : MAX_OPFS_READ_BYTES;
    const root = await getOpfsRoot();
    const parts = splitPath(path);
    if (parts.length === 0) {
      return { ok: false, error: 'path must point to a file' };
    }
    const fileName = parts[parts.length - 1];
    const dirParts = parts.slice(0, -1);
    let fileHandle: FileSystemFileHandle;
    try {
      const dir = await resolveDir(root, dirParts);
      fileHandle = await dir.getFileHandle(fileName);
    } catch (e) {
      const name = e instanceof Error ? e.name : '';
      if (name === 'NotFoundError') {
        return { ok: false, error: 'file not found: ' + path };
      }
      throw e;
    }
    const file = await fileHandle.getFile();
    const fullText = await file.text();
    const content = fullText.slice(0, limit);
    return {
      ok: true,
      data: {
        path,
        size: file.size,
        truncated: content.length < fullText.length,
        content,
      },
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const RISKY_PERMISSIONS = new Set<string>([
  'opfs:write',
  'local:write',
  'net:fetch',
  'net:transcribe',
  'ai:complete',
]);

function isRiskyPermission(perm: string): boolean {
  const parts = perm.split(':');
  const base = parts.length >= 2 ? `${parts[0]}:${parts[1]}` : perm;
  return RISKY_PERMISSIONS.has(base);
}

const PROVISION_POLL_INTERVAL_MS = 2000;
const PROVISION_POLL_TIMEOUT_MS = 180_000;

// Pending auto-destroy timers keyed by instanceId, so destroyHost can cancel
// them when the user destroys an instance manually.
const pendingAutoDestroy = new Map<string, ReturnType<typeof setTimeout>>();

function randomId(): string {
  try {
    const c = (globalThis as any).crypto;
    if (c && typeof c.randomUUID === 'function') {
      return String(c.randomUUID()).slice(0, 8);
    }
  } catch {
    /* ignore */
  }
  return Math.random().toString(36).slice(2, 10);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function storeServiceToken(serviceId: string, token: string): Promise<void> {
  const current = await getSettings();
  const serviceTokens = { ...(current.serviceTokens ?? {}), [serviceId]: token };
  await setSettings({ serviceTokens });
}

async function clearServiceToken(serviceId: string): Promise<void> {
  try {
    const current = await getSettings();
    if (current.serviceTokens && serviceId in current.serviceTokens) {
      const serviceTokens = { ...current.serviceTokens };
      delete serviceTokens[serviceId];
      await setSettings({ serviceTokens });
    }
  } catch {
    /* ignore */
  }
}

const provisionHostHandler: ToolHandler = async (args) => {
  try {
    const {
      provisionerId,
      imageId,
      size,
      name,
      capabilities,
      autoDestroyAfterSec,
      approved,
    } = (args ?? {}) as {
      provisionerId?: unknown;
      imageId?: unknown;
      size?: unknown;
      name?: unknown;
      capabilities?: unknown;
      autoDestroyAfterSec?: unknown;
      approved?: unknown;
    };
    if (typeof provisionerId !== 'string' || provisionerId.length === 0) {
      return { ok: false, error: 'provisionerId is required' };
    }
    if (typeof imageId !== 'string' || imageId.length === 0) {
      return { ok: false, error: 'imageId is required' };
    }
    if (typeof size !== 'string' || size.length === 0) {
      return { ok: false, error: 'size is required' };
    }
    const provisioner = await serviceRegistry.get(provisionerId);
    if (!provisioner) {
      return { ok: false, error: 'service not found: ' + provisionerId };
    }
    if (provisioner.kind !== 'provisioner') {
      return {
        ok: false,
        error: `service '${provisionerId}' is kind '${provisioner.kind}', not 'provisioner'`,
      };
    }
    if (!provisioner.capabilities.includes('provision')) {
      return {
        ok: false,
        error: `provisioner '${provisionerId}' does not declare the 'provision' capability`,
      };
    }

    const instanceName =
      typeof name === 'string' && name.length > 0
        ? name
        : 'aiwb-' + randomId();
    const caps = Array.isArray(capabilities)
      ? capabilities.filter((c): c is string => typeof c === 'string')
      : ['exec', 'fs', 'serve', 'peers'];

    // Cost gate: never provision without explicit approval.
    if (approved !== true) {
      let costPerHour: number | undefined;
      try {
        const imagesRes = await callServiceOp(provisionerId, 'listImages', {});
        if (imagesRes.ok) {
          const images =
            (imagesRes.data as { images?: Array<{ id: string; costPerHour?: number }> })
              ?.images ?? [];
          const match = images.find((i) => i.id === imageId);
          if (match && typeof match.costPerHour === 'number') {
            costPerHour = match.costPerHour;
          }
        }
      } catch {
        /* cost lookup is best-effort */
      }
      return {
        ok: true,
        data: {
          requiresConfirmation: true,
          executed: false,
          status: 'awaiting_approval',
          action: 'provisionHost',
          provisionerId,
          imageId,
          size,
          name: instanceName,
          capabilities: caps,
          autoDestroyAfterSec:
            typeof autoDestroyAfterSec === 'number' ? autoDestroyAfterSec : undefined,
          costPerHour,
          message:
            'NOT PROVISIONED — provisioning requires user approval (charges ' +
            'may apply). No instance was created. Re-call with approved:true ' +
            'after the user approves.',
        },
      };
    }

    // eslint-disable-next-line no-console
    console.debug('[aiwb:provision] provisionInstance', { provisionerId, imageId, size, name: instanceName, caps });
    const createRes = await callServiceOp(provisionerId, 'provisionInstance', {
      imageId,
      size,
      name: instanceName,
      capabilities: caps,
    });
    // eslint-disable-next-line no-console
    console.debug('[aiwb:provision] provisionInstance result', createRes);
    if (!createRes.ok) {
      return { ok: false, error: 'provisionInstance failed: ' + (createRes.error || 'unknown') };
    }
    const created = createRes.data as { id?: string; status?: string };
    const instanceId = created?.id;
    if (typeof instanceId !== 'string' || instanceId.length === 0) {
      return { ok: false, error: 'provisionInstance returned no instance id' };
    }

    // Poll until ready (or failed / timeout).
    const deadline = Date.now() + PROVISION_POLL_TIMEOUT_MS;
    let ready: {
      endpoint?: { wss?: string; baseUrl?: string };
      token?: string;
      hostInfo?: { hostId?: string; displayName?: string; capabilities?: string[] };
    } | null = null;
    while (Date.now() < deadline) {
      const getRes = await callServiceOp(provisionerId, 'getInstance', { id: instanceId });
      // eslint-disable-next-line no-console
      console.debug('[aiwb:provision] getInstance poll', instanceId, getRes.ok ? getRes.data : getRes.error);
      if (!getRes.ok) {
        return {
          ok: false,
          error: 'getInstance failed: ' + (getRes.error || 'unknown'),
          data: { instanceId },
        };
      }
      const inst = getRes.data as {
        status?: string;
        endpoint?: { wss?: string; baseUrl?: string };
        token?: string;
        hostInfo?: { hostId?: string; displayName?: string; capabilities?: string[] };
        failureReason?: string;
      };
      if (inst?.status === 'failed') {
        return {
          ok: false,
          error: 'provision failed: ' + (inst.failureReason || 'unknown'),
          data: { instanceId },
        };
      }
      if (inst?.status === 'degraded') {
        return {
          ok: false,
          error: 'provision degraded: ' + (inst.failureReason || 'unknown'),
          data: { instanceId },
        };
      }
      if (inst?.status === 'ready' || inst?.status === 'running') {
        ready = inst;
        break;
      }
      await sleep(PROVISION_POLL_INTERVAL_MS);
    }
    if (!ready) {
      return {
        ok: false,
        error: `provision timed out after ${PROVISION_POLL_TIMEOUT_MS / 1000}s`,
        data: { instanceId },
      };
    }
    const wss = ready.endpoint?.wss;
    if (typeof wss !== 'string' || wss.length === 0) {
      return {
        ok: false,
        error: 'provisioner returned ready instance without endpoint.wss',
        data: { instanceId },
      };
    }
    // The provisioner reports the container's own bridge IP as the endpoint.
    // The networks are reachable, so no host-side proxy device is used and
    // no private-IP warning is emitted.
    const serviceId = 'prov-' + instanceId;
    // The provisioner's register.sh / status.sh now advertise the full
    // normalized capability set (exec.run, files.*, serve.*, peers.*,
    // workspaces.*). Fall back to the full set when the provisioner omits
    // hostInfo.capabilities so the callService gate doesn't reject
    // workspaces.create / files.delete / serve.stop on a freshly provisioned
    // host that actually supports them.
    const DEFAULT_HOST_CAPS = [
      'exec.run',
      'files.read',
      'files.write',
      'files.delete',
      'files.mkdir',
      'files.list',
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
      'workspaces.list',
      'workspaces.get',
      'workspaces.create',
      'workspaces.delete',
    ];
    const hostCaps = Array.isArray(ready.hostInfo?.capabilities)
      ? ready.hostInfo!.capabilities!.filter((c): c is string => typeof c === 'string')
      : DEFAULT_HOST_CAPS;
    const tokenRef = `service:${serviceId}:token`;
    // eslint-disable-next-line no-console
    console.debug('[aiwb:provision] registering service', {
      serviceId,
      hostCaps,
      endpoint: ready.endpoint,
      hasToken: typeof ready.token === 'string' && ready.token.length > 0,
    });
    // Prefer the HTTP baseUrl for discovery/health probes when the
    // provisioner supplied one; fall back to the wss endpoint (callService
    // routes wss:// through the WebSocket transport).
    const httpBase =
      typeof ready.endpoint?.baseUrl === 'string' && ready.endpoint.baseUrl.length > 0
        ? ready.endpoint.baseUrl
        : wss;
    // Normalize short scope names ("exec", "fs:read", ...) to dotted
    // operation names (exec.run, files.read, ...) so the callService gate
    // accepts them. Already-dotted names pass through unchanged.
    const { normalizeCapabilities } = await import('../services/call');
    const normalizedCaps = normalizeCapabilities(hostCaps);
    // eslint-disable-next-line no-console
    console.debug('[aiwb:provision] normalizedCaps', normalizedCaps);
    await serviceRegistry.register({
      id: serviceId,
      name: ready.hostInfo?.displayName || instanceName,
      description: `Provisioned by ${provisionerId} (${imageId}/${size})`,
      kind: 'provisioned-host',
      baseUrl: httpBase,
      owner: 'third-party',
      capabilities: normalizedCaps,
      addedAt: Date.now(),
      lastSeenAt: Date.now(),
      status: 'unchecked',
      tokenRef,
      provisionedBy: {
        provisionerId,
        instanceId,
        provisionedAt: Date.now(),
      },
      costEstimate: { size, image: imageId },
    });
    if (typeof ready.token === 'string' && ready.token.length > 0) {
      // eslint-disable-next-line no-console
      console.debug('[aiwb:provision] storing token for', serviceId, 'len=' + ready.token.length);
      await storeServiceToken(serviceId, ready.token);
    } else {
      // Fail loudly: a ready instance with no token means the workbench
      // cannot authenticate to the host (every /v1 call 401s). This used to
      // be a silent skip — the service was registered with a tokenRef but no
      // stored token, and the first files.write failed with 401. Surface it
      // so the caller can re-fetch the token (getInstance now re-delivers it
      // on every poll) instead of registering a dead service.
      return {
        ok: false,
        error:
          'provisioner returned a ready instance without a token — cannot ' +
          'authenticate to the host. Re-run provisionHost (getInstance now ' +
          're-delivers the token on every poll) or set the token manually in ' +
          'the Services drawer.',
        data: { instanceId, serviceId },
      };
    }

    if (typeof autoDestroyAfterSec === 'number' && autoDestroyAfterSec > 0) {
      const timer = setTimeout(() => {
        pendingAutoDestroy.delete(instanceId);
        void destroyHostHandler({ provisionerId, instanceId });
      }, autoDestroyAfterSec * 1000);
      const t = timer as unknown as { unref?: () => void };
      if (typeof t.unref === 'function') t.unref();
      pendingAutoDestroy.set(instanceId, timer);
    }

    return {
      ok: true,
      data: {
        serviceId,
        instanceId,
        endpoint: ready.endpoint,
        hostInfo: ready.hostInfo,
      },
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const destroyHostHandler: ToolHandler = async (args) => {
  try {
    const { provisionerId, instanceId } = (args ?? {}) as {
      provisionerId?: unknown;
      instanceId?: unknown;
    };
    if (typeof provisionerId !== 'string' || provisionerId.length === 0) {
      return { ok: false, error: 'provisionerId is required' };
    }
    if (typeof instanceId !== 'string' || instanceId.length === 0) {
      return { ok: false, error: 'instanceId is required' };
    }
    const timer = pendingAutoDestroy.get(instanceId);
    if (timer) {
      clearTimeout(timer);
      pendingAutoDestroy.delete(instanceId);
    }
    const res = await callServiceOp(provisionerId, 'destroyInstance', {
      id: instanceId,
    });
    if (!res.ok) {
      // Do NOT remove the service record when the backend destroy failed —
      // that is how the chat claimed "removed" while `lxc ls` still showed
      // the container running. Keep the record so the user can retry.
      return { ok: false, error: 'destroyInstance failed: ' + (res.error || 'unknown') };
    }
    const serviceId = 'prov-' + instanceId;
    try {
      await serviceRegistry.remove(serviceId);
    } catch {
      /* already gone */
    }
    await clearServiceToken(serviceId);
    return { ok: true, data: { instanceId } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const RISKY_SERVICE_OPERATIONS = new Set<string>([
  'exec.run',
  'files.write',
  'files.delete',
  'files.mkdir',
  'serve.start',
  'serve.stop',
  'serve.stopAll',
  'workspaces.create',
  'workspaces.delete',
  'tokens.create',
  'tokens.revoke',
  'peers.invite',
  'peers.accept',
  'peers.reject',
  'peers.revoke',
]);

function isRiskyServiceOperation(op: string): boolean {
  return RISKY_SERVICE_OPERATIONS.has(op);
}

const enqueueTaskHandler: ToolHandler = async (args) => {
  try {
    const { sandboxId, params, prompt, approved } = (args ?? {}) as {
      sandboxId?: unknown;
      params?: unknown;
      prompt?: unknown;
      approved?: unknown;
    };
    if (typeof sandboxId !== 'string' || sandboxId.length === 0) {
      return { ok: false, error: 'sandboxId is required and must be a non-empty string' };
    }
    const sb = await registry.get(sandboxId);
    if (!sb) {
      return { ok: false, error: 'sandbox not found: ' + sandboxId };
    }
    const taskParams =
      params && typeof params === 'object' && !Array.isArray(params)
        ? (params as Record<string, unknown>)
        : {};
    const taskPrompt = typeof prompt === 'string' ? prompt : '';

    const risky = sb.permissions.filter((p) => isRiskyPermission(p));
    if (risky.length > 0 && approved !== true) {
      return {
        ok: true,
        data: {
          requiresConfirmation: true,
          executed: false,
          status: 'awaiting_approval',
          action: 'run',
          sandboxId,
          params: taskParams,
          prompt: taskPrompt,
          permissions: sb.permissions,
          riskyPermissions: risky,
          message:
            'NOT RUN — this sandbox declares risky permissions and requires ' +
            'user approval. No task was enqueued. Re-call with approved:true ' +
            'after the user approves.',
        },
      };
    }

    const task = await queue.enqueue(sandboxId, taskParams, taskPrompt);
    const exec = (window as any).__executor;
    if (!exec || typeof exec.run !== 'function') {
      return {
        ok: false,
        error: 'executor not available',
        data: { taskId: task.id, status: 'pending' },
      };
    }
    try {
      await exec.run(task.id);
    } catch (e) {
      return {
        ok: false,
        error: 'executor.run failed: ' + (e instanceof Error ? e.message : String(e)),
        data: { taskId: task.id },
      };
    }

    const after = await queue.get(task.id);
    if (!after) {
      return { ok: false, error: 'task disappeared after run' };
    }
    if (after.status === 'done') {
      return {
        ok: true,
        data: {
          taskId: task.id,
          status: 'done',
          result: after.result ? JSON.parse(after.result) : null,
        },
      };
    }
    if (after.status === 'failed') {
      return {
        ok: false,
        error: after.error || 'task failed',
        data: { taskId: task.id, status: 'failed' },
      };
    }
    return { ok: true, data: { taskId: task.id, status: after.status } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const getTaskStatusHandler: ToolHandler = async (args) => {
  try {
    const { taskId } = (args ?? {}) as { taskId?: unknown };
    if (typeof taskId !== 'string' || taskId.length === 0) {
      return { ok: false, error: 'taskId is required and must be a non-empty string' };
    }
    const t = await queue.get(taskId);
    if (!t) {
      return { ok: false, error: 'task not found: ' + taskId };
    }
    return { ok: true, data: t };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const cancelTaskHandler: ToolHandler = async (args) => {
  try {
    const { taskId } = (args ?? {}) as { taskId?: unknown };
    if (typeof taskId !== 'string' || taskId.length === 0) {
      return { ok: false, error: 'taskId is required and must be a non-empty string' };
    }
    const t = await queue.get(taskId);
    if (!t) {
      return { ok: false, error: 'task not found: ' + taskId };
    }
    await queue.cancel(taskId);
    return { ok: true, data: { taskId, status: 'cancelled' } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const getActiveSandboxesHandler: ToolHandler = async () => {
  try {
    const all = await registry.list();
    const tasks = await queue.list();
    const activeIds = new Set(
      tasks
        .filter((t) => ['pending', 'claimed', 'running'].includes(t.status))
        .map((t) => t.sandboxId),
    );
    return {
      ok: true,
      data: all
        .filter((s) => activeIds.has(s.id))
        .map((s) => ({ id: s.id, name: s.name })),
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const getRunningTasksHandler: ToolHandler = async () => {
  try {
    const tasks = await queue.list();
    return {
      ok: true,
      data: tasks
        .filter((t) => t.status === 'running')
        .map((t) => ({
          id: t.id,
          sandboxId: t.sandboxId,
          prompt: t.prompt,
          progress: (t as any).progress,
          updatedAt: t.updatedAt,
        })),
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const BANNED_SCRIPT_PATTERNS: { pattern: RegExp; reason: string }[] = [
  {
    pattern: /\beval\s*\(/,
    reason: 'eval() is forbidden — sandbox scripts must not JIT-eval code',
  },
  {
    pattern: /\bnew\s+Function\s*\(/,
    reason: 'new Function() is forbidden — same as eval',
  },
  {
    pattern: /\bsetTimeout\s*\(\s*['"`]/,
    reason: 'setTimeout with a string body is eval by another name',
  },
];

const REMOTE_IMPORT_PATTERN = /\bimport\s*\(\s*['"`]https?:\/\//;

interface CtxValidationIssue {
  kind: 'namespace' | 'method' | 'property';
  reference: string;
  suggestion: string | null;
  available: string[];
}

/**
 * Static scan of a sandbox script for ctx.* references and validate them
 * against the known ctx surface (src/sandbox/api-surface.ts). Catches typos
 * like ctx.fs.writeText / ctx.fs.readText / ctx.fs.listDir at authoring time
 * so the AI self-corrects on the same round instead of burning an approval.
 */
function validateCtxReferences(script: string): CtxValidationIssue[] {
  const issues: CtxValidationIssue[] = [];
  const seen = new Set<string>();

  // ctx.<ns>.<method>
  const nsMethodRe = /\bctx\.([A-Za-z_$][A-Za-z0-9_$]*)\.([A-Za-z_$][A-Za-z0-9_$]*)/g;
  let m: RegExpExecArray | null;
  while ((m = nsMethodRe.exec(script)) !== null) {
    const ns = m[1];
    const method = m[2];
    const ref = `ctx.${ns}.${method}`;
    if (seen.has(ref)) continue;
    seen.add(ref);
    if (!KNOWN_CTX_NAMESPACES.has(ns)) {
      // Could be a property access on a non-namespace (e.g. ctx.params.foo).
      // Only flag if it looks like a namespace call (followed by "(").
      const after = script.slice(m.index + m[0].length);
      if (/^\s*\(/.test(after)) {
        const suggestion = suggestClosest(ns, [...KNOWN_CTX_NAMESPACES]);
        issues.push({
          kind: 'namespace',
          reference: ref,
          suggestion: suggestion ? `ctx.${suggestion}` : null,
          available: [...KNOWN_CTX_NAMESPACES],
        });
      }
      continue;
    }
    const methods = KNOWN_CTX_NAMESPACE_METHODS.get(ns);
    if (methods && !methods.has(method)) {
      const available = CTX_NAMESPACE_METHOD_LIST.get(ns) ?? [];
      const suggestion = suggestClosest(method, available);
      issues.push({
        kind: 'method',
        reference: ref,
        suggestion: suggestion ? `ctx.${ns}.${suggestion}` : null,
        available,
      });
    }
  }

  // ctx.<name> (top-level method or property)
  const topRe = /\bctx\.([A-Za-z_$][A-Za-z0-9_$]*)\b(?!\s*\.)/g;
  while ((m = topRe.exec(script)) !== null) {
    const name = m[1];
    const ref = `ctx.${name}`;
    if (seen.has(ref)) continue;
    if (KNOWN_CTX_NAMESPACES.has(name)) continue;
    if (KNOWN_CTX_METHODS.has(name)) continue;
    if (KNOWN_CTX_PROPERTIES.has(name)) continue;
    seen.add(ref);
    const candidates = [
      ...KNOWN_CTX_METHODS,
      ...KNOWN_CTX_PROPERTIES,
      ...KNOWN_CTX_NAMESPACES,
    ];
    const suggestion = suggestClosest(name, candidates);
    issues.push({
      kind: 'property',
      reference: ref,
      suggestion: suggestion ? `ctx.${suggestion}` : null,
      available: candidates,
    });
  }

  return issues;
}

function normalizePermissionSet(perms: readonly string[]): string {
  return [...new Set(perms)].sort().join('|');
}

function wordOverlapRatio(a: string, b: string): number {
  const tokenize = (s: string): Set<string> =>
    new Set(
      s
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length > 2),
    );
  const wa = tokenize(a);
  const wb = tokenize(b);
  if (wa.size === 0 || wb.size === 0) return 0;
  let shared = 0;
  for (const w of wa) {
    if (wb.has(w)) shared += 1;
  }
  return shared / Math.min(wa.size, wb.size);
}

const createSandboxHandler: ToolHandler = async (args) => {
  const { manifest, script, intentional } = (args ?? {}) as {
    manifest?: unknown;
    script?: unknown;
    intentional?: unknown;
  };

  if (!manifest || typeof manifest !== 'object') {
    return { ok: false, error: 'manifest is required and must be an object' };
  }
  if (typeof script !== 'string' || script.length === 0) {
    return { ok: false, error: 'script is required and must be a non-empty string' };
  }

  let parsed;
  try {
    parsed = SandboxManifestSchema.parse(manifest);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: 'manifest validation failed: ' + msg };
  }

  if (!Array.isArray(parsed.permissions) || parsed.permissions.length === 0) {
    return {
      ok: false,
      error: 'manifest.permissions must declare at least one capability',
    };
  }

  for (const { pattern, reason } of BANNED_SCRIPT_PATTERNS) {
    if (pattern.test(script)) {
      return { ok: false, error: 'script rejected: ' + reason };
    }
  }

  if (REMOTE_IMPORT_PATTERN.test(script)) {
    if (!parsed.permissions.includes('net:fetch')) {
      return {
        ok: false,
        error:
          'script has remote import() but manifest.permissions does not declare net:fetch',
      };
    }
  }

  if (script.length > MAX_SCRIPT_BYTES) {
    return {
      ok: false,
      error:
        'script exceeds ' +
        MAX_SCRIPT_BYTES +
        ' bytes (' +
        script.length +
        '); refuse to auto-register',
    };
  }

  const ctxIssues = validateCtxReferences(script);
  if (ctxIssues.length > 0) {
    const first = ctxIssues[0];
    const hintParts: string[] = [];
    if (first.suggestion) hintParts.push(`Did you mean ${first.suggestion}?`);
    hintParts.push(`Available: ${first.available.join(', ')}`);
    return {
      ok: false,
      error: `unknown ctx method: ${first.reference}`,
      hints: hintParts.join(' '),
      issues: ctxIssues.map((i) => ({
        reference: i.reference,
        suggestion: i.suggestion,
        available: i.available,
      })),
    } as { ok: boolean; data?: unknown; error?: string };
  }

  if (intentional !== true) {
    try {
      const existing = await registry.list();
      const newPermKey = normalizePermissionSet(parsed.permissions);
      const newDesc = parsed.description || '';
      const newIdLower = parsed.id.toLowerCase();
      for (const sb of existing) {
        if (sb.id === parsed.id) continue;
        const samePerms =
          normalizePermissionSet(sb.permissions) === newPermKey;
        if (!samePerms) continue;
        const overlap = wordOverlapRatio(newDesc, sb.description || '');
        const namesExisting =
          newDesc.toLowerCase().includes(sb.id.toLowerCase()) ||
          newDesc.toLowerCase().includes((sb.name || '').toLowerCase()) ||
          newIdLower.includes(sb.id.toLowerCase());
        if (overlap >= 0.5 || namesExisting) {
          return {
            ok: false,
            error: 'duplicate_suspect',
            suspect: sb.id,
            message:
              `This sandbox has the same permissions as '${sb.id}' ` +
              `(description: '${sb.description}'). Reuse it, or pass ` +
              '`intentional = true` to proceed anyway.',
          };
        }
      }
    } catch {
      /* duplicate check is best-effort */
    }
  }

  return {
    ok: true,
    data: {
      requiresConfirmation: true,
      executed: false,
      status: 'awaiting_approval',
      manifest: parsed,
      script,
      byteSize: script.length,
      scriptLineCount: script.split('\n').length,
      message:
        'NOT INSTALLED — the user must review and approve this sandbox before ' +
        'it is registered. Nothing was registered yet.',
    },
  };
};

const getSandboxApiHandler: ToolHandler = async () => {
  try {
    return { ok: true, data: getSandboxApiSurface() };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const listServiceKindsHandler: ToolHandler = async () => {
  try {
    return { ok: true, data: { kinds: listServiceKinds() } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const listServicesHandler: ToolHandler = async () => {
  try {
    const services = await serviceRegistry.list();
    return {
      ok: true,
      data: services.map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        kind: s.kind,
        baseUrl: s.baseUrl,
        owner: s.owner,
        capabilities: s.capabilities,
        status: s.status,
        lastSeenAt: s.lastSeenAt,
      })),
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const installServiceHandler: ToolHandler = async (args) => {
  try {
    const { id, name, description, kind, baseUrl, owner, capabilities, protocolVersion, tokenRef, operations } =
      (args ?? {}) as Record<string, unknown>;
    if (typeof id !== 'string' || id.length === 0) {
      return { ok: false, error: 'id is required and must be a non-empty string' };
    }
    if (typeof name !== 'string' || name.length === 0) {
      return { ok: false, error: 'name is required and must be a non-empty string' };
    }
    if (typeof baseUrl !== 'string' || baseUrl.length === 0) {
      return { ok: false, error: 'baseUrl is required and must be a non-empty string' };
    }
    const existing = await serviceRegistry.get(id);
    if (existing) {
      return {
        ok: false,
        error: 'service already registered: ' + id,
        data: { id: existing.id, name: existing.name },
      };
    }
    const ops =
      operations && typeof operations === 'object' && !Array.isArray(operations)
        ? (operations as Record<string, any>)
        : undefined;
    const kindStr = typeof kind === 'string' ? kind : 'host';
    if (kindStr === 'custom' && (!ops || Object.keys(ops).length === 0)) {
      return {
        ok: false,
        error:
          'kind "custom" requires an operations map — pass operations: ' +
          '{ "<opName>": { method, path, op?, query?, bodyFrom? } }. ' +
          'Call listServiceKinds() for the shape.',
      };
    }
    const caps = Array.isArray(capabilities)
      ? capabilities.filter((c): c is string => typeof c === 'string')
      : ops
        ? Object.keys(ops)
        : [];
    const service = {
      id,
      name,
      description: typeof description === 'string' ? description : '',
      kind: kindStr as any,
      baseUrl,
      owner: (typeof owner === 'string' ? owner : 'self') as any,
      capabilities: caps,
      protocolVersion: typeof protocolVersion === 'string' ? protocolVersion : undefined,
      addedAt: Date.now(),
      status: 'unchecked' as const,
      tokenRef: typeof tokenRef === 'string' ? tokenRef : '',
      ...(ops ? { operations: ops } : {}),
    };
    await serviceRegistry.register(service);
    return { ok: true, data: service };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const IMMUTABLE_SERVICE_FIELDS = new Set<string>([
  'id',
  'kind',
  'tokenRef',
  'addedAt',
]);

const MUTABLE_SERVICE_FIELDS = new Set<string>([
  'name',
  'description',
  'baseUrl',
  'owner',
  'capabilities',
  'operations',
  'status',
  'lastSeenAt',
  'protocolVersion',
  'provisionedBy',
  'costEstimate',
]);

const updateServiceHandler: ToolHandler = async (args) => {
  try {
    const { id, patch } = (args ?? {}) as { id?: unknown; patch?: unknown };
    if (typeof id !== 'string' || id.length === 0) {
      return { ok: false, error: 'id is required and must be a non-empty string' };
    }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return { ok: false, error: 'patch is required and must be an object' };
    }
    const existing = await serviceRegistry.get(id);
    if (!existing) {
      return { ok: false, error: 'service not found: ' + id };
    }
    const patchObj = patch as Record<string, unknown>;
    for (const key of Object.keys(patchObj)) {
      if (IMMUTABLE_SERVICE_FIELDS.has(key)) {
        return { ok: false, error: `cannot patch ${key}: immutable` };
      }
      if (key === 'provisionedBy') {
        const pb = patchObj[key];
        if (pb && typeof pb === 'object' && !Array.isArray(pb)) {
          const pbObj = pb as Record<string, unknown>;
          if ('provisionerId' in pbObj) {
            return {
              ok: false,
              error: 'cannot patch provisionedBy.provisionerId: immutable',
            };
          }
          if ('instanceId' in pbObj) {
            return {
              ok: false,
              error: 'cannot patch provisionedBy.instanceId: immutable',
            };
          }
        }
      }
      if (!MUTABLE_SERVICE_FIELDS.has(key)) {
        return { ok: false, error: `cannot patch ${key}: unknown field` };
      }
    }
    const updated = await serviceRegistry.update(id, patchObj as any);
    return { ok: true, data: { service: updated } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const removeServiceHandler: ToolHandler = async (args) => {
  try {
    const { id } = (args ?? {}) as { id?: unknown };
    if (typeof id !== 'string' || id.length === 0) {
      return { ok: false, error: 'id is required and must be a non-empty string' };
    }
    const existing = await serviceRegistry.get(id);
    if (!existing) {
      return { ok: false, error: 'service not found: ' + id };
    }
    await serviceRegistry.remove(id);
    try {
      await serviceRegistry.clearToken(id);
    } catch {
      /* token clear is best-effort */
    }
    return { ok: true, data: { removed: id } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const setServiceTokenHandler: ToolHandler = async (args) => {
  try {
    const { id, token } = (args ?? {}) as { id?: unknown; token?: unknown };
    if (typeof id !== 'string' || id.length === 0) {
      return { ok: false, error: 'id is required and must be a non-empty string' };
    }
    if (typeof token !== 'string' || token.length === 0) {
      return { ok: false, error: 'token is required and must be a non-empty string' };
    }
    const existing = await serviceRegistry.get(id);
    if (!existing) {
      return { ok: false, error: 'service not found: ' + id };
    }
    await serviceRegistry.setToken(id, token);
    return { ok: true, data: { id, tokenSet: true } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const callServiceHandler: ToolHandler = async (args) => {
  try {
    const { id, operation, args: opArgs, approved } = (args ?? {}) as {
      id?: unknown;
      operation?: unknown;
      args?: unknown;
      approved?: unknown;
    };
    if (typeof id !== 'string' || id.length === 0) {
      return { ok: false, error: 'id is required and must be a non-empty string' };
    }
    if (typeof operation !== 'string' || operation.length === 0) {
      return { ok: false, error: 'operation is required and must be a non-empty string' };
    }
    const payload =
      opArgs && typeof opArgs === 'object' && !Array.isArray(opArgs)
        ? (opArgs as Record<string, unknown>)
        : {};

    const service = await serviceRegistry.get(id);
    if (!service) {
      return { ok: false, error: 'service not found: ' + id };
    }
    // eslint-disable-next-line no-console
    console.debug('[aiwb:callService] tool', { id, operation, args: payload, approved, service: { kind: service.kind, baseUrl: service.baseUrl, capabilities: service.capabilities, tokenRef: service.tokenRef } });
    if (
      service.kind !== 'provisioner' &&
      service.kind !== 'provisioned-host' &&
      (service.kind as string) !== 'custom' &&
      !service.capabilities.includes(operation)
    ) {
      return {
        ok: false,
        error:
          `service '${id}' does not declare capability '${operation}' — ` +
          'click Discover on the service in the Services drawer to refresh ' +
          'its capabilities from the host, then retry.',
      };
    }
    if ((service.kind as string) === 'custom') {
      const declared = service.operations ?? {};
      if (!Object.prototype.hasOwnProperty.call(declared, operation)) {
        const known = Object.keys(declared).join(', ') || '(none)';
        return {
          ok: false,
          error:
            `unknown custom operation: ${operation} (declared: ${known}). ` +
            'Custom services only accept operations declared in their ' +
            'operations map — call listServiceKinds() for the shape.',
        };
      }
    }
    // NOTE: provisioned-host services are gated by callService() itself
    // (which checks service.capabilities against the operation name). The
    // short-circuit above only skips the check for provisioner/provisioned-host
    // kinds so the provisioner's short-verb capabilities ('provision','exec')
    // don't block its own operations. For provisioned-host, callService still
    // enforces the capability list — see src/services/call.ts.
    //
    // IMPORTANT: a provisioned-host record created BEFORE the capability list
    // was widened (register.sh/status.sh used to advertise only exec.run,
    // files.read/write/list, serve.start, peers.list) will still reject
    // workspaces.create / files.delete / serve.stop with "does not declare
    // capability" even though the host supports them. Re-run discoverService
    // on the service (Services drawer → Discover) to refresh its capabilities
    // from the host's /.well-known/workbench-host, or re-provision.

    if (
      requiresWorkspace(operation) &&
      (payload.id ?? payload.workspaceId ?? payload.workspace) === undefined
    ) {
      return {
        ok: false,
        error:
          `operation '${operation}' requires a workspace id — pass ` +
          'args: { workspaceId: "<id>", ... }. Use workspaces.list first if ' +
          'the service declares it.',
      };
    }

    if (
      (operation === 'exec.run' || operation === 'serve.start') &&
      typeof payload.command === 'string' &&
      /\s/.test(payload.command.trim())
    ) {
      return {
        ok: false,
        error:
          `'${operation}' takes command as the executable ONLY (shell:false). ` +
          `Got command "${payload.command}" containing whitespace — split it: ` +
          `{ command: "echo", args: ["hello", "world"] }. For shell features ` +
          `use { command: "sh", args: ["-c", "..."] }.`,
      };
    }

    const risky = isRiskyServiceOperation(operation) ? [operation] : [];
    if (risky.length > 0 && approved !== true) {
      // eslint-disable-next-line no-console
      console.debug('[aiwb:callService] requiresConfirmation', { id, operation, risky });
      // Pre-flight the capability gate BEFORE asking for approval. If the
      // service record doesn't declare the operation, the user would click
      // Approve and then get a capability-gate rejection — a confusing
      // "I approved it and it failed" round-trip. Reject up front instead so
      // the model can tell the user to click Discover first.
      if (
        service.kind !== 'provisioner' &&
        service.kind !== 'provisioned-host' &&
        (service.kind as string) !== 'custom' &&
        !service.capabilities.includes(operation)
      ) {
        return {
          ok: false,
          error:
            `service '${id}' does not declare capability '${operation}' — ` +
            'click Discover on the service in the Services drawer to refresh ' +
            'its capabilities from the host, then retry.',
        };
      }
      if ((service.kind as string) === 'custom') {
        const declared = service.operations ?? {};
        if (!Object.prototype.hasOwnProperty.call(declared, operation)) {
          const known = Object.keys(declared).join(', ') || '(none)';
          return {
            ok: false,
            error:
              `unknown custom operation: ${operation} (declared: ${known}). ` +
              'Custom services only accept operations declared in their ' +
              'operations map — call listServiceKinds() for the shape.',
          };
        }
      }
      return {
        ok: true,
        data: {
          requiresConfirmation: true,
          // Explicitly mark that NOTHING has been executed yet. The old
          // shape (ok:true + requiresConfirmation) was read by the model as
          // "the call succeeded" — it then reported files.write/pwd as
          // "passed" when no request had been sent. `executed:false` and
          // `status:'awaiting_approval'` make it unambiguous that this is a
          // gate, not a result.
          executed: false,
          status: 'awaiting_approval',
          action: 'callService',
          id,
          operation,
          args: payload,
          capabilities: service.capabilities,
          riskyCapabilities: risky,
          message:
            `NOT EXECUTED — '${operation}' on '${id}' requires user approval. ` +
            'No network request was made. Re-call with approved:true after ' +
            'the user approves.',
        },
      };
    }

    // eslint-disable-next-line no-console
    console.debug('[aiwb:callService] invoking callServiceOp', { id, operation, payload, approved });
    const result = await callServiceOp(id, operation, payload);
    // eslint-disable-next-line no-console
    console.debug('[aiwb:callService] result', { id, operation, ok: result.ok, error: result.error, result });
    return result;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const discoverServiceHandler: ToolHandler = async (args) => {
  try {
    const { id, baseUrl } = (args ?? {}) as { id?: unknown; baseUrl?: unknown };
    let targetBase = typeof baseUrl === 'string' ? baseUrl : '';
    let serviceId = typeof id === 'string' ? id : '';
    if (!targetBase && serviceId) {
      const service = await serviceRegistry.get(serviceId);
      if (!service) {
        return { ok: false, error: 'service not found: ' + serviceId };
      }
      targetBase = service.baseUrl;
    }
    if (!targetBase) {
      return { ok: false, error: 'id or baseUrl is required' };
    }
    let kind: string | undefined;
    if (serviceId) {
      const svc = await serviceRegistry.get(serviceId);
      kind = svc?.kind;
    }
    if (kind === 'provisioner' || kind === undefined) {
      // Provisioners expose /.well-known/provisioner; hosts expose
      // /.well-known/workbench-host. Try provisioner first for provisioner
      // (or unknown) kinds, then fall back to the host well-known.
      const base = targetBase.replace(/\/+$/, '');
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (serviceId) {
        try {
          const settings = await getSettings();
          const tok = settings.serviceTokens?.[serviceId];
          if (typeof tok === 'string' && tok.length > 0) {
            headers['authorization'] = `Bearer ${tok}`;
          }
        } catch {
          /* token lookup is best-effort */
        }
      }
      let provRes: Response | null = null;
      try {
        provRes = await fetch(base + '/.well-known/provisioner', {
          method: 'GET',
          headers,
        });
      } catch {
        provRes = null;
      }
      if (provRes && provRes.ok) {
        let doc: Record<string, unknown> = {};
        try {
          doc = (await provRes.json()) as Record<string, unknown>;
        } catch {
          doc = {};
        }
        const rawCaps = Array.isArray(doc.capabilities)
          ? (doc.capabilities as unknown[]).filter(
              (c): c is string => typeof c === 'string',
            )
          : [];
        const caps = rawCaps;
        if (serviceId) {
          const service = await serviceRegistry.get(serviceId);
          if (service) {
            await serviceRegistry.update(serviceId, {
              capabilities: caps,
              protocolVersion:
                (typeof doc.protocolVersion === 'string'
                  ? doc.protocolVersion
                  : service.protocolVersion),
              status: 'reachable',
              lastSeenAt: Date.now(),
            });
          }
        }
        return {
          ok: true,
          data: {
            ...doc,
            capabilities: caps,
            rawCapabilities: rawCaps,
          },
        };
      }
      if (kind === 'provisioner') {
        return {
          ok: false,
          error:
            'provisioner well-known fetch failed: ' +
            (provRes ? `${provRes.status} ${provRes.statusText}` : 'network error'),
        };
      }
      // Unknown kind: fall through to host well-known.
    }
    const res = await discoverService(targetBase);
    if (!res.ok) {
      return { ok: false, error: res.error, data: { corsError: res.corsError === true } };
    }
    const caps = res.data?.capabilities ?? [];
    const rawCaps = res.data?.rawCapabilities ?? caps;
    if (serviceId) {
      const service = await serviceRegistry.get(serviceId);
      if (service) {
        await serviceRegistry.update(serviceId, {
          capabilities: caps,
          protocolVersion: res.data?.protocolVersion ?? service.protocolVersion,
          status: 'reachable',
          lastSeenAt: Date.now(),
        });
      }
    }
    return {
      ok: true,
      data: { ...res.data, capabilities: caps, rawCapabilities: rawCaps },
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

type StateNoteMap = Record<string, { value: string; updatedAt: number }>;

async function readStateNotes(): Promise<StateNoteMap> {
  const settings = await getSettings();
  const notes = settings.stateNotes;
  if (!notes || typeof notes !== 'object') return {};
  return { ...notes };
}

async function writeStateNotes(notes: StateNoteMap): Promise<void> {
  await setSettings({ stateNotes: notes });
}

const updateStateNoteHandler: ToolHandler = async (args) => {
  try {
    const { key, value } = (args ?? {}) as { key?: unknown; value?: unknown };
    if (typeof key !== 'string' || key.length === 0) {
      return { ok: false, error: 'key is required and must be a non-empty string' };
    }
    if (typeof value !== 'string') {
      return { ok: false, error: 'value is required and must be a string' };
    }
    const notes = await readStateNotes();
    notes[key] = { value, updatedAt: Date.now() };
    await writeStateNotes(notes);
    return { ok: true, data: { key, value, updatedAt: notes[key].updatedAt } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const getStateNoteHandler: ToolHandler = async (args) => {
  try {
    const { key } = (args ?? {}) as { key?: unknown };
    const notes = await readStateNotes();
    if (typeof key === 'string' && key.length > 0) {
      const entry = notes[key];
      if (!entry) {
        return { ok: false, error: 'state note not found: ' + key };
      }
      return { ok: true, data: { key, ...entry } };
    }
    return { ok: true, data: notes };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const clearStateNoteHandler: ToolHandler = async (args) => {
  try {
    const { key } = (args ?? {}) as { key?: unknown };
    const notes = await readStateNotes();
    if (typeof key === 'string' && key.length > 0) {
      if (!(key in notes)) {
        return { ok: false, error: 'state note not found: ' + key };
      }
      delete notes[key];
      await writeStateNotes(notes);
      return { ok: true, data: { cleared: [key] } };
    }
    const cleared = Object.keys(notes);
    await writeStateNotes({});
    return { ok: true, data: { cleared } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

// ── getRecentCalls: queryable archive of this chat's tool calls ──────────
// The AI's own memory of what it did. Reads the persisted chat record (the
// same data the UI renders) and returns compact summaries of past tool calls
// so the model can cross-check its memory instead of re-running calls.
//
// The current chat id is set by chat.tsx before each runBridge call via
// setCurrentChatId() (module-level context). Falls back to the most recently
// updated chat when unset.
let currentChatId: string | null = null;

export function setCurrentChatId(id: string | null): void {
  currentChatId = id;
}

export function getCurrentChatId(): string | null {
  return currentChatId;
}

const RECENT_CALLS_DEFAULT_LIMIT = 10;
const RECENT_CALLS_MAX_LIMIT = 50;
const RECENT_CALLS_PREVIEW_CHARS = 200;
const RECENT_CALLS_FULL_RESULT_BYTES = 4000;
const RECENT_CALLS_TOTAL_BUDGET_BYTES = 10000;

function truncateString(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max);
}

function truncateArgsSummary(
  args: unknown,
  maxChars = RECENT_CALLS_PREVIEW_CHARS,
): unknown {
  if (args === undefined || args === null) return args;
  if (typeof args === 'string') return truncateString(args, maxChars);
  if (typeof args !== 'object') return args;
  // Shallow-clone and truncate string values so the summary stays compact.
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    if (typeof v === 'string') {
      out[k] = truncateString(v, maxChars);
    } else if (Array.isArray(v)) {
      out[k] = v.map((item) =>
        typeof item === 'string' ? truncateString(item, maxChars) : item,
      );
    } else {
      out[k] = v;
    }
  }
  return out;
}

const getRecentCallsHandler: ToolHandler = async (args) => {
  try {
    const {
      limit,
      toolName,
      service,
      sinceMs,
      includeResults,
      chatId,
    } = (args ?? {}) as {
      limit?: unknown;
      toolName?: unknown;
      service?: unknown;
      sinceMs?: unknown;
      includeResults?: unknown;
      chatId?: unknown;
    };

    const limitNum =
      typeof limit === 'number' && Number.isFinite(limit) && limit > 0
        ? Math.min(Math.floor(limit), RECENT_CALLS_MAX_LIMIT)
        : RECENT_CALLS_DEFAULT_LIMIT;
    const filterToolName =
      typeof toolName === 'string' && toolName.length > 0 ? toolName : null;
    const filterService =
      typeof service === 'string' && service.length > 0 ? service : null;
    const filterSince =
      typeof sinceMs === 'number' && Number.isFinite(sinceMs) ? sinceMs : null;
    const wantFull = includeResults === true;

    // Resolve the chat record: explicit chatId param → module-level context →
    // most recently updated chat.
    let record: ChatRecord | null = null;
    const explicitId =
      typeof chatId === 'string' && chatId.length > 0 ? chatId : null;
    if (explicitId) {
      record = await getChat(explicitId);
    } else if (currentChatId) {
      record = await getChat(currentChatId);
    }
    if (!record) {
      const all = await listChats();
      record = all.length > 0 ? all[0] : null;
    }
    if (!record) {
      return {
        ok: true,
        data: { calls: [], totalMatched: 0, truncated: false },
      };
    }

    // Collect every tool call from every message, newest first. Messages are
    // stored oldest→newest; iterate in reverse so the newest calls come first.
    interface Collected {
      ts: number;
      toolName: string;
      ok: boolean;
      args: Record<string, unknown>;
      result: { ok: boolean; data?: unknown; error?: string };
    }
    const collected: Collected[] = [];
    const msgs = record.messages ?? [];
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i];
      if (!m.toolCalls || m.toolCalls.length === 0) continue;
      // Within a message, later tool calls are newer.
      for (let j = m.toolCalls.length - 1; j >= 0; j -= 1) {
        const tc = m.toolCalls[j];
        const r = tc.result as
          | { ok?: boolean; data?: unknown; error?: string }
          | undefined;
        // Skip entries whose result is still the literal 'pending' string
        // (the UI placeholder before the tool ran).
        if (r === ('pending' as unknown)) continue;
        const ok = r?.ok === true;
        const callArgs =
          tc.args && typeof tc.args === 'object' && !Array.isArray(tc.args)
            ? (tc.args as Record<string, unknown>)
            : {};
        collected.push({
          ts: m.ts ?? 0,
          toolName: tc.name,
          ok,
          args: callArgs,
          result: {
            ok,
            data: r?.data,
            error: r?.error,
          },
        });
      }
    }

    // Apply filters.
    const matched = collected.filter((c) => {
      if (filterToolName && c.toolName !== filterToolName) return false;
      if (filterService) {
        if (c.toolName !== 'callService') return false;
        const sid = c.args.id ?? c.args.serviceId;
        if (String(sid ?? '') !== filterService) return false;
      }
      if (filterSince !== null && c.ts < filterSince) return false;
      return true;
    });

    const totalMatched = matched.length;
    const truncated = totalMatched > limitNum;
    const slice = matched.slice(0, limitNum);

    // Build summary rows, respecting the total response budget.
    const calls: Array<Record<string, unknown>> = [];
    let budgetUsed = 0;
    for (const c of slice) {
      const resultJson = JSON.stringify(c.result);
      const resultSizeBytes = resultJson.length;
      const row: Record<string, unknown> = {
        ts: c.ts,
        toolName: c.toolName,
        ok: c.ok,
        argsSummary: truncateArgsSummary(c.args),
        resultPreview: truncateString(resultJson, RECENT_CALLS_PREVIEW_CHARS),
      };
      if (resultSizeBytes > RECENT_CALLS_PREVIEW_CHARS) {
        row.resultSizeBytes = resultSizeBytes;
      }
      if (wantFull) {
        if (resultSizeBytes > RECENT_CALLS_FULL_RESULT_BYTES) {
          row.result = truncateString(resultJson, RECENT_CALLS_FULL_RESULT_BYTES);
          row.resultTruncated = true;
        } else {
          row.result = c.result;
        }
      }
      const rowSize = JSON.stringify(row).length;
      if (budgetUsed + rowSize > RECENT_CALLS_TOTAL_BUDGET_BYTES && calls.length > 0) {
        break;
      }
      budgetUsed += rowSize;
      calls.push(row);
    }

    return {
      ok: true,
      data: {
        calls,
        totalMatched,
        truncated: truncated || calls.length < slice.length,
      },
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const getServiceCallTraceHandler: ToolHandler = async (args) => {
  try {
    const { limit, includeDiag } = (args ?? {}) as { limit?: unknown; includeDiag?: unknown };
    const all = getServiceCallTrace();
    const n =
      typeof limit === 'number' && limit > 0 ? Math.floor(limit) : all.length;
    const out: Record<string, unknown> = { trace: all.slice(-n) };
    if (includeDiag === true) {
      const { getDiagLog } = await import('../services/call');
      out.diag = getDiagLog().slice(-n);
    }
    return { ok: true, data: out };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const probeServeUrlHandler: ToolHandler = async (args) => {
  try {
    const { url } = (args ?? {}) as { url?: unknown };
    if (typeof url !== 'string' || url.length === 0) {
      return { ok: false, error: 'url is required and must be a non-empty string' };
    }
    const res = await probeServeUrl(url);
    return { ok: true, data: res };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const probeServeViaProxyHandler: ToolHandler = async (args) => {
  try {
    const { id, workspaceId, port, path } = (args ?? {}) as {
      id?: unknown;
      workspaceId?: unknown;
      port?: unknown;
      path?: unknown;
    };
    if (typeof id !== 'string' || id.length === 0) {
      return { ok: false, error: 'id (service id) is required' };
    }
    if (typeof workspaceId !== 'string' || workspaceId.length === 0) {
      return { ok: false, error: 'workspaceId is required' };
    }
    const portNum = typeof port === 'number' ? port : Number(port);
    if (!Number.isFinite(portNum) || portNum <= 0) {
      return { ok: false, error: 'port must be a positive number' };
    }
    const res = await probeServeViaProxy(
      id,
      workspaceId,
      portNum,
      typeof path === 'string' && path.length > 0 ? path : '/',
    );
    return { ok: true, data: res };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

const checkServiceHandler: ToolHandler = async (args) => {
  try {
    const { id } = (args ?? {}) as { id?: unknown };
    if (typeof id !== 'string' || id.length === 0) {
      return { ok: false, error: 'id is required and must be a non-empty string' };
    }
    const service = await serviceRegistry.get(id);
    if (!service) {
      return { ok: false, error: 'service not found: ' + id };
    }
    const base = service.baseUrl.replace(/\/+$/, '');
    const started = Date.now();
    if (service.kind === 'provisioner') {
      // Provisioners expose /.well-known/provisioner (not the host
      // /.well-known/workbench-host) and their /v1/health is auth-gated.
      // Reachability is signalled by the well-known responding at all.
      try {
        const headers: Record<string, string> = { Accept: 'application/json' };
        try {
          const settings = await getSettings();
          const tok = settings.serviceTokens?.[id];
          if (typeof tok === 'string' && tok.length > 0) {
            headers['authorization'] = `Bearer ${tok}`;
          }
        } catch {
          /* token lookup is best-effort */
        }
        const res = await fetch(base + '/.well-known/provisioner', {
          method: 'GET',
          headers,
        });
        const latencyMs = Date.now() - started;
        const reachable = res.status < 500;
        await serviceRegistry.update(id, {
          status: reachable ? 'reachable' : 'unreachable',
          lastSeenAt: reachable ? Date.now() : service.lastSeenAt,
        });
        return {
          ok: true,
          data: {
            id,
            reachable,
            httpStatus: res.status,
            latencyMs,
            status: reachable ? 'reachable' : 'unreachable',
          },
        };
      } catch (e) {
        await serviceRegistry.update(id, { status: 'unreachable' });
        return {
          ok: true,
          data: {
            id,
            reachable: false,
            error: e instanceof Error ? e.message : String(e),
            status: 'unreachable',
          },
        };
      }
    }
    try {
      const res = await fetch(base + '/v1/health', { method: 'GET' });
      const latencyMs = Date.now() - started;
      const reachable = res.ok;
      await serviceRegistry.update(id, {
        status: reachable ? 'reachable' : 'unreachable',
        lastSeenAt: reachable ? Date.now() : service.lastSeenAt,
      });
      return {
        ok: true,
        data: {
          id,
          reachable,
          httpStatus: res.status,
          latencyMs,
          status: reachable ? 'reachable' : 'unreachable',
        },
      };
    } catch (e) {
      await serviceRegistry.update(id, { status: 'unreachable' });
      return {
        ok: true,
        data: {
          id,
          reachable: false,
          error: e instanceof Error ? e.message : String(e),
          status: 'unreachable',
        },
      };
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

export const TOOLS: ToolDef[] = [
  {
    name: 'listSandboxes',
    description:
      'List all registered sandboxes. Returns an array of { id, name, version, ' +
      'description, permissions }. Use the returned id with getSandbox, ' +
      'enqueueTask, or getActiveSandboxes.',
    parameters: { type: 'object', properties: {}, required: [] },
    handler: listSandboxesHandler,
  },
  {
    name: 'getSandbox',
    description:
      'Get the manifest for a sandbox by its id. Returns the full manifest ' +
      '(id, name, description, version, entry, permissions, inputSchema) plus ' +
      'the script source (truncated to ~4KB) and a scriptTruncated flag. Use ' +
      'this to inspect what will actually run before enqueueing a task.',
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'The sandbox id (slug) to look up.',
        },
      },
      required: ['id'],
    },
    handler: getSandboxHandler,
  },
  {
    name: 'createSandbox',
    description:
      'Author + register a new sandbox. Provide a complete manifest and an ' +
      'ES module script. The manifest MUST include id, name, description, ' +
      'version, entry, permissions (at least one, from the enum), and ' +
      'inputSchema. The script MUST export the entry function as a NAMED ' +
      'export with signature: export async function <entry>(ctx, params) { ... }.',
    parameters: {
      type: 'object',
      properties: {
        manifest: {
          type: 'object',
          description: 'Sandbox manifest per SandboxManifestSchema.',
          properties: {
            id: {
              type: 'string',
              description: 'Unique slug, lowercase, hyphens ok',
            },
            name: {
              type: 'string',
              description: 'Human display name',
            },
            description: {
              type: 'string',
              description: 'One-sentence purpose',
            },
            version: {
              type: 'string',
              description: 'Semver, e.g. "0.1.0"',
            },
            entry: {
              type: 'string',
              description: 'Exported function name; default "run"',
            },
            permissions: {
              type: 'array',
              description:
                'REQUIRED. Must declare at least one. Values MUST be from the enum.',
              items: {
                type: 'string',
                enum: [
                  'opfs:read',
                  'opfs:write',
                  'local:read',
                  'local:write',
                  'net:fetch',
                  'net:transcribe',
                  'ai:complete',
                ],
                description:
                  'Base capabilities from the enum, or scoped forms like ' +
                  '"opfs:write:local/uploads" or "net:service:<service-id>".',
              },
              minItems: 1,
            },
            inputSchema: {
              type: 'object',
              description:
                'JSON Schema for the params argument, or { type:"object", properties:{}, required:[] }',
            },
          },
          required: [
            'id',
            'name',
            'description',
            'version',
            'entry',
            'permissions',
            'inputSchema',
          ],
        },
        script: {
          type: 'string',
          description:
            'ES module source. Must export the entry function as a NAMED export. ' +
            'Signature: export async function <entry>(ctx, params) { ... }. ' +
            'ctx has: fs, fetch, progress, checkpoint, resumeData, params. ' +
            'Return a JSON-serializable value.',
        },
        intentional: {
          type: 'boolean',
          description:
            'Set true to bypass the duplicate-sandbox warning when an existing ' +
            'sandbox has the same permissions and a similar description.',
        },
      },
      required: ['manifest', 'script'],
    },
    handler: createSandboxHandler,
  },
  {
    name: 'getSandboxApi',
    description:
      'Return the full sandbox ctx capability surface: every ctx method and ' +
      'namespace (ctx.fs.read/readBinary/readRange/write/list/stat, ctx.fetch, ' +
      'ctx.audio.decode, ctx.service.call, ctx.progress, ctx.log, ' +
      'ctx.checkpoint, ctx.params, ctx.resumeData), the permission each ' +
      'requires, and the script format constraints. Call this BEFORE authoring ' +
      'a sandbox — method names are strict (write, not writeText; read, not ' +
      'readText). Never guess a ctx method name.',
    parameters: { type: 'object', properties: {}, required: [] },
    handler: getSandboxApiHandler,
  },
  {
    name: 'mountLocalFolder',
    description:
      'NOT available via tool call — mounting a local folder requires a user ' +
      'gesture (showDirectoryPicker). Returns { ok:false, error:"not_available_via_tool", ' +
      'hint } directing the user to the Files drawer. After the user mounts, call ' +
      'listOPFSFiles({ path: "local" }) to see its contents.',
    parameters: { type: 'object', properties: {}, required: [] },
    handler: mountLocalFolderHandler,
  },
  {
    name: 'copyLocalToOPFS',
    description:
      'NOT available via tool call — copying from a mounted local folder requires ' +
      'a persisted handle and user gesture. Returns { ok:false, ' +
      'error:"not_available_via_tool", hint } directing the user to the Files ' +
      'drawer. After the user copies, call listOPFSFiles to verify.',
    parameters: {
      type: 'object',
      properties: {
        handleId: { type: 'string' },
        subpath: { type: 'string' },
      },
      required: ['handleId'],
    },
    handler: copyLocalToOPFSHandler,
  },
  {
    name: 'listOPFSFiles',
    description:
      'List files and directories in an OPFS directory. Pass path (e.g. "local", ' +
      '"sandboxes", or "" for the OPFS root). Returns an array of ' +
      '{ name, kind: "file"|"directory", path } where path is the full path ' +
      'usable with readOPFSFile.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'OPFS directory path, e.g. "local" or "" for root.',
        },
      },
      required: ['path'],
    },
    handler: listOPFSFilesHandler,
  },
  {
    name: 'readOPFSFile',
    description:
      'Read the (truncated) text content of an OPFS file. Pass path (e.g. ' +
      '"local/index.html") and optional maxBytes (default 8192). Returns ' +
      '{ path, size, truncated, content }.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'OPFS file path, e.g. "local/index.html".',
        },
        maxBytes: {
          type: 'number',
          description: 'Max bytes of content to return (default 8192).',
        },
      },
      required: ['path'],
    },
    handler: readOPFSFileHandler,
  },
  {
    name: 'enqueueTask',
    description:
      'Enqueue and run a task for a sandbox. Requires sandboxId (the sandbox ' +
      'id/slug) and optional params (an object matching the sandbox ' +
      'inputSchema). If the sandbox declares any risky permission ' +
      '(opfs:write, local:write, net:fetch, net:transcribe, ai:complete) and ' +
      'approved !== true, returns { requiresConfirmation: true, action: "run", ' +
      'sandboxId, params, prompt, permissions, riskyPermissions } WITHOUT ' +
      'enqueuing. Re-call with approved: true to actually run. Otherwise ' +
      'enqueues, runs via the executor, and returns { taskId, status, result }.',
    parameters: {
      type: 'object',
      properties: {
        sandboxId: {
          type: 'string',
          description: 'The sandbox id (slug) to run the task in.',
        },
        params: {
          type: 'object',
          description:
            'Arguments passed to the sandbox entry function; must match the ' +
            'sandbox inputSchema. Defaults to {}.',
        },
        prompt: {
          type: 'string',
          description: 'Optional human-readable prompt/description for the task.',
        },
        approved: {
          type: 'boolean',
          description:
            'Set true to confirm running a sandbox with risky permissions. ' +
            'Omit or false to receive a requiresConfirmation response instead.',
        },
      },
      required: ['sandboxId'],
    },
    handler: enqueueTaskHandler,
  },
  {
    name: 'getTaskStatus',
    description:
      'Get status/progress/logs of a task by taskId. Returns status, progress, ' +
      'and logs for the task returned by enqueueTask.',
    parameters: {
      type: 'object',
      properties: {
        taskId: {
          type: 'string',
          description: 'The taskId returned by enqueueTask.',
        },
      },
      required: ['taskId'],
    },
    handler: getTaskStatusHandler,
  },
  {
    name: 'cancelTask',
    description:
      'Cancel a queued or running task by taskId. Returns whether the task was ' +
      'cancelled.',
    parameters: {
      type: 'object',
      properties: {
        taskId: {
          type: 'string',
          description: 'The taskId returned by enqueueTask.',
        },
      },
      required: ['taskId'],
    },
    handler: cancelTaskHandler,
  },
  {
    name: 'getActiveSandboxes',
    description:
      'List sandboxes that currently have tasks in pending, claimed, or running ' +
      'status. Returns an array of { id, name }.',
    parameters: { type: 'object', properties: {}, required: [] },
    handler: getActiveSandboxesHandler,
  },
  {
    name: 'getRunningTasks',
    description:
      'List tasks currently in running status. Returns an array of ' +
      '{ id, sandboxId, prompt, progress, updatedAt }.',
    parameters: { type: 'object', properties: {}, required: [] },
    handler: getRunningTasksHandler,
  },
  {
    name: 'listServiceKinds',
    description:
      'Describe the Service kinds the workbench supports (host, provisioner, ' +
      'provisioned-host, custom) and the operations each one accepts. Call ' +
      'this BEFORE registering a new service so you pick the right kind. ' +
      'A service that does not conform to host/provisioner must be registered ' +
      'as kind "custom" with an operations map.',
    parameters: { type: 'object', properties: {}, required: [] },
    handler: listServiceKindsHandler,
  },
  {
    name: 'listServices',
    description:
      'List all registered services (host protocol endpoints). Returns an array ' +
      'of { id, name, description, kind, baseUrl, owner, capabilities, status, ' +
      'lastSeenAt }. Use the returned id with callService or checkService.',
    parameters: { type: 'object', properties: {}, required: [] },
    handler: listServicesHandler,
  },
  {
    name: 'installService',
    description:
      'Register a new service endpoint. Requires id, name, baseUrl. Optional: ' +
      'description, kind ("host"|"peer"|"external-api"|"provisioner"|' +
      '"provisioned-host"|"custom"), owner ("self"|"peer"|"third-party"), ' +
      'capabilities (array of operation names like "workspaces.list", ' +
      '"exec.run", "files.read", "serve.start", "audit.list"), ' +
      'protocolVersion, tokenRef. For kind "custom" you MUST pass an ' +
      'operations map — see listServiceKinds(). Fails if a service with the ' +
      'same id already exists.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Unique service id (slug).' },
        name: { type: 'string', description: 'Human display name.' },
        description: { type: 'string', description: 'One-sentence purpose.' },
        kind: {
          type: 'string',
          enum: ['host', 'peer', 'external-api', 'provisioner', 'provisioned-host', 'custom'],
          description:
            'Service kind. Default "host". Use "custom" for a service that ' +
            'does not conform to the host/provisioner protocol — then pass ' +
            'an operations map.',
        },
        operations: {
          type: 'object',
          description:
            'For kind "custom": a map of operation name -> ' +
            '{ method, path, op?, query?, bodyFrom? }. `op` is injected into ' +
            'the POST body as {op: "<name>", ...args}. Path supports {arg} ' +
            'interpolation. When omitted, capabilities is derived from the ' +
            'operation names.',
        },
        baseUrl: {
          type: 'string',
          description: 'Base URL of the service, e.g. "http://localhost:7777".',
        },
        owner: {
          type: 'string',
          enum: ['self', 'peer', 'third-party'],
          description: 'Who owns the service. Default "self".',
        },
        capabilities: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Operation names this service supports, e.g. ["workspaces.list", ' +
            '"exec.run", "files.read"]. Known operations: ' +
            listOperations().join(', ') +
            '.',
        },
        protocolVersion: { type: 'string' },
        tokenRef: {
          type: 'string',
          description: 'Reference to a stored auth token (optional).',
        },
      },
      required: ['id', 'name', 'baseUrl'],
    },
    handler: installServiceHandler,
  },
  {
    name: 'updateService',
    description:
      'Patch an existing service record. Requires id and patch (a partial ' +
      'Service object). Only mutable fields are allowed: name, description, ' +
      'baseUrl, owner, capabilities, operations, status, lastSeenAt, ' +
      'protocolVersion, provisionedBy, costEstimate. Immutable fields (id, ' +
      'kind, tokenRef, addedAt, provisionedBy.provisionerId, ' +
      'provisionedBy.instanceId) are rejected with "cannot patch <field>: ' +
      'immutable". Does NOT touch the stored token — use setServiceToken for ' +
      'that. Use this after a serve restart to patch baseUrl to the new port ' +
      'instead of asking the user to re-register. Returns { service }.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Service id to patch.' },
        patch: {
          type: 'object',
          description:
            'Partial Service object with only mutable fields: name, ' +
            'description, baseUrl, owner, capabilities, operations, status, ' +
            'lastSeenAt, protocolVersion, provisionedBy, costEstimate.',
        },
      },
      required: ['id', 'patch'],
    },
    handler: updateServiceHandler,
  },
  {
    name: 'removeService',
    description:
      'Remove a service record from the registry and clear its stored token. ' +
      'Requires id. Returns { removed: id }. Use only when the record is ' +
      'fundamentally wrong or the service is gone — for field changes use ' +
      'updateService instead.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Service id to remove.' },
      },
      required: ['id'],
    },
    handler: removeServiceHandler,
  },
  {
    name: 'setServiceToken',
    description:
      'Store the bearer token for a service in the settings store (under the ' +
      'record\'s tokenRef, or "svc:<id>" when tokenRef is empty). Requires id ' +
      'and token. Verifies the service exists (fails if not). Does NOT verify ' +
      'the token by making a request — it just stores it. Returns ' +
      '{ id, tokenSet: true }.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Service id.' },
        token: { type: 'string', description: 'Bearer token to store.' },
      },
      required: ['id', 'token'],
    },
    handler: setServiceTokenHandler,
  },
  {
    name: 'callService',
    description:
      'Call an operation on a registered service. Requires id (service id) and ' +
      'operation (one of: ' +
      listOperations().join(', ') +
      '; provisioner services additionally accept: ' +
      listProvisionerOperations().join(', ') +
      '). Optional args object is passed as the request body (POST) or query ' +
      'params (GET/DELETE). The service must declare the operation in its ' +
      'capabilities. Risky operations (exec.run, files.write, files.delete, ' +
      'files.mkdir, serve.start, serve.stop, serve.stopAll, workspaces.create, ' +
      'workspaces.delete, tokens.create, tokens.revoke, peers.invite, ' +
      'peers.accept, peers.reject, peers.revoke) require approved: true — ' +
      'otherwise returns { requiresConfirmation: true, ... } WITHOUT making a ' +
      'network request. Returns { ok, data, error }.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Service id.' },
        operation: {
          type: 'string',
          description:
            'Operation name, e.g. "workspaces.list" or "exec.run". For a ' +
            'service of kind "custom", this must be a key of the service\'s ' +
            'operations map (see listServiceKinds()).',
        },
        args: {
          type: 'object',
          description:
            'Operation arguments (JSON object). Defaults to {}. Workspace-scoped ' +
            'operations (exec.run, files.*, serve.*, workspaces.get/delete) ' +
            'require args.workspaceId, e.g. { "workspaceId": "smoke", ' +
            '"command": "echo", "args": ["hello", "world"] }. NOTE: for ' +
            'exec.run and serve.start, `command` is the executable ONLY and ' +
            'arguments go in the separate `args` array — the host spawns with ' +
            'shell:false, so "echo hello world" as command fails with ENOENT. ' +
            'For shell features use { "command": "sh", "args": ["-c", "..."] }. ' +
            'IMPORTANT for serve.start: the host ALWAYS assigns the port and ' +
            'passes it to the child as $PORT. A caller-supplied `port` is ' +
            'ignored (and logged). The server MUST bind $PORT — never a literal ' +
            'port. If args hardcode a port (e.g. ["-m","http.server","9091"]) ' +
            'the child binds 9091 while the host probes its own assigned port, ' +
            'and readiness times out with a 504 whose detail mentions the ' +
            'hardcoded-port mismatch. Use e.g. ' +
            '{ "command": "sh", "args": ["-c", "exec python3 -m http.server \\"$PORT\\""] }. ' +
            'The 201 response includes portAssignedByHost: true.',
        },
        approved: {
          type: 'boolean',
          description:
            'Set true to confirm calling a risky operation (exec.run, ' +
            'files.write, serve.start, serve.stop). Omit or false to receive ' +
            'a requiresConfirmation response instead.',
        },
      },
      required: ['id', 'operation'],
    },
    handler: callServiceHandler,
  },
  {
    name: 'discoverService',
    description:
      'GET the discovery document for a service. For provisioner services ' +
      '(kind "provisioner") this GETs <baseUrl>/.well-known/provisioner first ' +
      'and falls back to <baseUrl>/.well-known/workbench-host; for host/peer/' +
      'external-api services it GETs <baseUrl>/.well-known/workbench-host. ' +
      'Returns the discovery document (version, protocolVersion, id, name, ' +
      'owner, capabilities, rawCapabilities). Pass id (a registered service) ' +
      'or baseUrl. When id ' +
      'is given, the service record is updated with the discovered ' +
      'capabilities, protocolVersion, status "reachable" and lastSeenAt. ' +
      'Capabilities are normalized: hosts may advertise short scope names ' +
      '("exec", "fs:read", "fs:write", "fs:list", "serve", "peers") which are ' +
      'expanded to dotted operation names (exec.run, files.read, ...). The ' +
      'raw list the host advertised is returned as rawCapabilities. Use this ' +
      'to bootstrap a newly added service before calling its operations.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Registered service id to discover.' },
        baseUrl: {
          type: 'string',
          description: 'Base URL to probe, e.g. "http://localhost:7777".',
        },
      },
      required: [],
    },
    handler: discoverServiceHandler,
  },
  {
    name: 'checkService',
    description:
      'Probe a service for reachability. For host/peer/external-api services ' +
      'this GETs <baseUrl>/v1/health. For provisioner services it GETs ' +
      '<baseUrl>/.well-known/provisioner instead (provisioners auth-gate ' +
      '/v1/health, so a 401 there is NOT a token problem). Updates the service ' +
      'status to "reachable" or "unreachable" and lastSeenAt. Returns ' +
      '{ id, reachable, httpStatus, latencyMs, status }.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Service id to check.' },
      },
      required: ['id'],
    },
    handler: checkServiceHandler,
  },
  {
    name: 'getRecentCalls',
    description:
      'Query this chat\'s own tool-call history and return compact summaries ' +
      'of past tool calls. Use this to recall what a previous tool call ' +
      'returned instead of re-running it. Params: limit (default 10, max 50), ' +
      'toolName (filter by tool name, e.g. "files.write" or "exec.run"), ' +
      'service (filter by callService serviceId — only applies when toolName ' +
      'is "callService"), sinceMs (only calls newer than this unix ms ' +
      'timestamp), includeResults (default false — return full result JSON ' +
      'instead of a 200-char preview). Returns { calls: [{ ts, toolName, ok, ' +
      'argsSummary, resultPreview, resultSizeBytes?, result? }], totalMatched, ' +
      'truncated }.',
    parameters: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          description: 'Max number of calls to return (default 10, max 50).',
        },
        toolName: {
          type: 'string',
          description:
            'Filter by tool name, e.g. "files.write", "exec.run", "callService".',
        },
        service: {
          type: 'string',
          description:
            'Filter by callService serviceId (only applies when toolName is ' +
            '"callService").',
        },
        sinceMs: {
          type: 'number',
          description: 'Only include calls newer than this unix ms timestamp.',
        },
        includeResults: {
          type: 'boolean',
          description:
            'If true, include the full result JSON (truncated to 4000 bytes). ' +
            'Default false — a 200-char preview only.',
        },
        chatId: {
          type: 'string',
          description:
            'Optional chat id to query. Defaults to the current chat.',
        },
      },
      required: [],
    },
    handler: getRecentCallsHandler,
  },
  {
    name: 'getServiceCallTrace',
    description:
      'Return the recent service-call audit log (last ~200 calls): for each ' +
      'call, the service id, operation, HTTP method, full URL, request body, ' +
      'HTTP status, response body, error, duration and whether a bearer token ' +
      'was attached. Use this to diagnose "the AI says it called the host but ' +
      'nothing happened" — it shows exactly what was sent and what came back.',
    parameters: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          description: 'Return only the last N entries (default: all).',
        },
        includeDiag: {
          type: 'boolean',
          description:
            'Also include the full diagnostic log (every fetch, token lookup, ' +
            'capability gate decision, wss frame). Use this to trace exactly ' +
            'what happened when a call appears to do nothing.',
        },
      },
      required: [],
    },
    handler: getServiceCallTraceHandler,
  },
  {
    name: 'probeServeUrl',
    description:
      'GET a URL from the browser\'s own network context and report whether it ' +
      'is reachable. Use this to test whether a serve started on the host is ' +
      'actually reachable from the user\'s browser tab (e.g. ' +
      '"http://localhost:8090/hello.txt"). If the host\'s own probe succeeded ' +
      'but this fails, the host is on a different machine or bound to loopback ' +
      'there — the browser cannot reach it via localhost. In that case use ' +
      'probeServeViaProxy instead.',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Full URL to GET, e.g. "http://localhost:8090/hello.txt".',
        },
      },
      required: ['url'],
    },
    handler: probeServeUrlHandler,
  },
  {
    name: 'provisionHost',
    description:
      'Provision a new VM instance from a provisioner service and register it ' +
      'as a provisioned-host service. Requires provisionerId (a Service of ' +
      'kind "provisioner" that declares the "provision" capability), imageId, ' +
      'and size. Optional: name, capabilities (default ' +
      '["exec","fs","serve","peers"]), autoDestroyAfterSec. COST GATE: the ' +
      'first call returns { requiresConfirmation: true, action: "provisionHost", ' +
      'provisionerId, imageId, size, name, costPerHour } WITHOUT provisioning — ' +
      'the user must approve (charges may apply). Re-call with approved: true ' +
      'to actually provision: creates the instance, polls getInstance until ' +
      'status "ready" (up to 180s), registers a Service with id ' +
      '"prov-<instanceId>" and kind "provisioned-host" pointing at the ' +
      'instance\'s wss endpoint, and stores the one-time token. Returns ' +
      '{ serviceId, instanceId, endpoint, hostInfo }.',
    parameters: {
      type: 'object',
      properties: {
        provisionerId: {
          type: 'string',
          description: 'Service id of the provisioner (kind "provisioner").',
        },
        imageId: {
          type: 'string',
          description: 'Image id to boot, e.g. "debian-12". Use listImages via callService to discover.',
        },
        size: {
          type: 'string',
          description: 'Instance size, e.g. "small".',
        },
        name: {
          type: 'string',
          description: 'Optional instance name (default "aiwb-<random>").',
        },
        capabilities: {
          type: 'array',
          items: { type: 'string' },
          description: 'Capabilities to request (default ["exec","fs","serve","peers"]).',
        },
        autoDestroyAfterSec: {
          type: 'number',
          description: 'Optional: auto-destroy the instance after this many seconds.',
        },
        approved: {
          type: 'boolean',
          description:
            'Set true to confirm provisioning (charges may apply). Omit or ' +
            'false to receive a requiresConfirmation response instead.',
        },
      },
      required: ['provisionerId', 'imageId', 'size'],
    },
    handler: provisionHostHandler,
  },
  {
    name: 'destroyHost',
    description:
      'Destroy a provisioned VM instance and remove its provisioned-host ' +
      'service. Requires provisionerId and instanceId. Calls destroyInstance ' +
      'on the provisioner, removes the "prov-<instanceId>" service from the ' +
      'registry, clears its stored token, and cancels any pending ' +
      'auto-destroy timer. Returns { instanceId }.',
    parameters: {
      type: 'object',
      properties: {
        provisionerId: {
          type: 'string',
          description: 'Service id of the provisioner that owns the instance.',
        },
        instanceId: {
          type: 'string',
          description: 'The instance id returned by provisionHost.',
        },
      },
      required: ['provisionerId', 'instanceId'],
    },
    handler: destroyHostHandler,
  },
  {
    name: 'updateStateNote',
    description:
      'Set or update a working-memory state note (persists across turns). ' +
      'Requires key (short identifier, e.g. "vm:hello") and value (one-line ' +
      'fact, e.g. "running pid 19937, cursor 56, banner clean"). Use this ' +
      'after changing system state (creating, starting, writing, deleting) so ' +
      'the next turn knows what is true. Keep notes short — one line per fact.',
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Short note key, e.g. "vm:hello".' },
        value: { type: 'string', description: 'One-line fact to remember.' },
      },
      required: ['key', 'value'],
    },
    handler: updateStateNoteHandler,
  },
  {
    name: 'getStateNote',
    description:
      'Read working-memory state notes. Pass key to read one entry, or omit ' +
      'key to return all notes as a map of { key: { value, updatedAt } }. ' +
      'Read these before planning — they record what was true at the end of ' +
      'previous turns.',
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Optional note key to read.' },
      },
      required: [],
    },
    handler: getStateNoteHandler,
  },
  {
    name: 'clearStateNote',
    description:
      'Remove a working-memory state note. Pass key to clear one entry, or ' +
      'omit key to clear all notes. Use when a note is obsolete — stale notes ' +
      'are worse than no notes.',
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Optional note key to clear.' },
      },
      required: [],
    },
    handler: clearStateNoteHandler,
  },
  {
    name: 'probeServeViaProxy',
    description:
      'Probe a serve started on the host THROUGH the host\'s own proxy route ' +
      '(/proxy/<workspaceId>/<serveId>/). This is the reachability test that ' +
      'works when the host is on a different machine than the browser tab: the ' +
      'browser talks to the host\'s baseUrl (which it can already reach, since ' +
      'callService works) and the host forwards to the serve\'s loopback port ' +
      'on its own machine. Resolves the serveId from the port via serve.list, ' +
      'then GETs the proxy URL with the service token attached. Use this when ' +
      'probeServeUrl("http://localhost:<port>/") fails with "Failed to fetch" ' +
      'while serve.list shows the server alive. Requires the service to declare ' +
      'serve.list and a token with the serve or fs:read scope. NOTE: the port ' +
      'must be the host-assigned port returned by serve.start (portAssignedByHost: ' +
      'true) — not a literal port you asked the server to bind.',
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Service id (e.g. "local-7777").',
        },
        workspaceId: {
          type: 'string',
          description: 'Workspace id the serve belongs to (e.g. "smoke").',
        },
        port: {
          type: 'number',
          description: 'The port the serve is listening on (e.g. 9090).',
        },
        path: {
          type: 'string',
          description: 'Path to GET on the serve (default "/").',
        },
      },
      required: ['id', 'workspaceId', 'port'],
    },
    handler: probeServeViaProxyHandler,
  },
];

export function getTool(name: string): ToolDef | undefined {
  return TOOLS.find((t) => t.name === name);
}

export function toOpenAITools(): OpenAI.Chat.Completions.ChatCompletionTool[] {
  return TOOLS.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

export async function runTool(
  name: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const tool = getTool(name);
  if (!tool) {
    return { ok: false, error: `unknown tool: ${name}` };
  }
  try {
    return await tool.handler(args);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
