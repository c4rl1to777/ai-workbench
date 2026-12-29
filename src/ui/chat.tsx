import { useEffect, useRef, useState } from 'preact/hooks';
import { runBridge } from '../ai/bridge';
import { runTool, setCurrentChatId as setToolChatId } from '../ai/tools';
import { SandboxPreview } from './sandbox-preview';
import { registry } from '../sandbox/registry';
import { serviceRegistry } from '../services/registry';
import { discoverService, getServiceCallTrace } from '../services/call';
import type { SandboxManifest } from '../sandbox/manifest';
import type { ChatMessage, ChatRecord, ChatToolCall } from '../shared/types';
import type { Service } from '../services/types';
import {
  createChat,
  deleteChat,
  listChats,
  saveChat,
} from '../shared/chat-store';
import { ChatsSidebar } from './chats-sidebar';

export type { ChatMessage, ChatToolCall };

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

const URL_RE = /\bhttps?:\/\/[^\s<>"'`)\]]+/g;

// The model sometimes narrates a tool call in its text instead of emitting a
// real tool_call (e.g. "[tool callService({\"id\":\"prov-...\",\"operation\":
// \"serve.start\",...}) -> awaiting_approval]"). When that happens no approval
// card renders and the user sees nothing. This parser recovers the call so the
// UI can execute it and render the card.
//
// Matches: [tool <name>(<json-ish args>) -> ...]  or  [tool call <name>(...)]
const TOOL_TEXT_RE =
  /\[tool\s+(?:call\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*?)\)\s*(?:->[^\]]*)?\]/g;

function extractToolCallsFromText(
  text: string,
): Array<{ name: string; args: Record<string, unknown> }> {
  const out: Array<{ name: string; args: Record<string, unknown> }> = [];
  if (!text) return out;
  TOOL_TEXT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOOL_TEXT_RE.exec(text)) !== null) {
    const name = m[1];
    const rawArgs = m[2].trim();
    if (!rawArgs) {
      out.push({ name, args: {} });
      continue;
    }
    // Try to parse the args as JSON. The model often emits truncated JSON
    // (e.g. `{"id":"prov-...","operation":"serve.start","args":{"workspaceId":
    // "ws1","command":"sh","args":["-c","exec p)`) — a hard parse fails. Fall
    // back to a best-effort brace-balancing repair, then to a key/value scan.
    let parsed: Record<string, unknown> | null = null;
    try {
      const v = JSON.parse(rawArgs);
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        parsed = v as Record<string, unknown>;
      }
    } catch {
      parsed = null;
    }
    if (!parsed) {
      parsed = repairTruncatedJson(rawArgs);
    }
    if (parsed) {
      out.push({ name, args: parsed });
    }
  }
  return out;
}

// Best-effort repair of truncated JSON: close any open strings/brackets/braces
// so JSON.parse can succeed. Returns null if the result still won't parse.
function repairTruncatedJson(raw: string): Record<string, unknown> | null {
  let s = raw.trim();
  // Drop a trailing incomplete key/value fragment after the last comma.
  // Walk the string tracking string state and bracket depth.
  let inStr = false;
  let esc = false;
  const stack: string[] = [];
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (inStr) {
      if (esc) {
        esc = false;
      } else if (ch === '\\') {
        esc = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === '{' || ch === '[') {
      stack.push(ch === '{' ? '}' : ']');
    } else if (ch === '}' || ch === ']') {
      stack.pop();
    }
  }
  // If we ended inside a string, close it.
  if (inStr) s += '"';
  // Trim a dangling comma or colon before closing.
  s = s.replace(/[,:]\s*$/, '');
  // Close any open brackets/braces.
  while (stack.length > 0) {
    s += stack.pop();
  }
  try {
    const v = JSON.parse(s);
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return v as Record<string, unknown>;
    }
  } catch {
    /* fall through */
  }
  return null;
}

function linkify(text: string): Array<string | { href: string; label: string }> {
  const out: Array<string | { href: string; label: string }> = [];
  let last = 0;
  let m: RegExpExecArray | null;
  URL_RE.lastIndex = 0;
  while ((m = URL_RE.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const raw = m[0];
    // Trim trailing punctuation that's likely sentence punctuation, not URL.
    const trimmed = raw.replace(/[.,;:!?]+$/, '');
    out.push({ href: trimmed, label: trimmed });
    last = m.index + trimmed.length;
    URL_RE.lastIndex = last;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function LinkifiedText({ text }: { text: string }) {
  const parts = linkify(text);
  return (
    <>
      {parts.map((p, i) =>
        typeof p === 'string' ? (
          <span key={i}>{p}</span>
        ) : (
          <a
            key={i}
            href={p.href}
            target="_blank"
            rel="noopener noreferrer"
            class="chat-link"
          >
            {p.label}
          </a>
        ),
      )}
    </>
  );
}

interface RunApprovalCardProps {
  sandboxId: string;
  permissions: string[];
  riskyPermissions: string[];
  params: Record<string, unknown>;
  prompt: string;
  onApprove: () => void;
  onReject: () => void;
}

function RunApprovalCard(props: RunApprovalCardProps) {
  const {
    sandboxId,
    permissions,
    riskyPermissions,
    params,
    prompt,
    onApprove,
    onReject,
  } = props;
  const riskySet = new Set(
    riskyPermissions.length > 0
      ? riskyPermissions
      : permissions.filter((p) => isRiskyPermission(p)),
  );
  const paramsJson = JSON.stringify(params ?? {}, null, 2);
  const paramsDisplay =
    paramsJson.length > 300 ? paramsJson.slice(0, 300) + '…' : paramsJson;
  return (
    <div class="run-approval-card">
      <div class="run-approval-header">
        Sandbox {sandboxId} declares risky permissions:
      </div>
      <div class="run-approval-permissions">
        {permissions.map((p) => (
          <span
            key={p}
            class={
              riskySet.has(p)
                ? 'perm-badge perm-badge-risky'
                : 'perm-badge'
            }
          >
            {p}
          </span>
        ))}
      </div>
      {prompt && <div class="run-approval-prompt">{prompt}</div>}
      <pre class="run-approval-params">{paramsDisplay}</pre>
      <div class="run-approval-actions">
        <button type="button" class="btn-run" onClick={onApprove}>
          Run
        </button>
        <button type="button" class="btn-reject" onClick={onReject}>
          Reject
        </button>
      </div>
    </div>
  );
}

interface ProvisionApprovalCardProps {
  provisionerId: string;
  imageId: string;
  size: string;
  name: string;
  costPerHour?: number;
  onApprove: () => void;
  onReject: () => void;
  onAllowForChat?: () => void;
}

function ProvisionApprovalCard(props: ProvisionApprovalCardProps) {
  const {
    provisionerId,
    imageId,
    size,
    name,
    costPerHour,
    onApprove,
    onReject,
    onAllowForChat,
  } = props;
  return (
    <div class="provision-approval-card provision-approval-card-cost">
      <div class="provision-approval-warning">
        ⚠ This will spin up a VM. Charges may apply.
      </div>
      <div class="provision-approval-details">
        <div>
          <span class="provision-label">provisioner:</span> {provisionerId}
        </div>
        <div>
          <span class="provision-label">image:</span> {imageId}
        </div>
        <div>
          <span class="provision-label">size:</span> {size}
        </div>
        <div>
          <span class="provision-label">name:</span> {name}
        </div>
        {typeof costPerHour === 'number' && (
          <div>
            <span class="provision-label">estimated cost:</span> $
            {costPerHour.toFixed(4)}/hour
          </div>
        )}
      </div>
      <div class="provision-approval-actions">
        <button type="button" class="btn-allow" onClick={onApprove}>
          Allow
        </button>
        <button type="button" class="btn-reject" onClick={onReject}>
          Reject
        </button>
        {onAllowForChat && (
          <button type="button" class="btn-allow-chat" onClick={onAllowForChat}>
            Allow for this chat
          </button>
        )}
      </div>
    </div>
  );
}

interface ServiceEditModalProps {
  service: Service;
  onClose: () => void;
  onSaved: () => void;
}

function ServiceEditModal({ service, onClose, onSaved }: ServiceEditModalProps) {
  const [name, setName] = useState<string>(service.name);
  const [description, setDescription] = useState<string>(service.description ?? '');
  const [baseUrl, setBaseUrl] = useState<string>(service.baseUrl);
  const [capabilitiesText, setCapabilitiesText] = useState<string>(
    (service.capabilities ?? []).join('\n'),
  );
  const [operationsText, setOperationsText] = useState<string>(
    service.operations ? JSON.stringify(service.operations, null, 2) : '',
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<boolean>(false);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const onBackdropClick = (ev: MouseEvent) => {
    if (ev.target === ev.currentTarget) onClose();
  };

  const onSave = async () => {
    setError(null);
    const nextName = name.trim();
    if (!nextName) {
      setError('name is required');
      return;
    }
    const nextBaseUrl = baseUrl.trim();
    if (!/^https?:\/\/\S+$/i.test(nextBaseUrl) && !/^wss?:\/\/\S+$/i.test(nextBaseUrl)) {
      setError('baseUrl must be an http(s):// or ws(s):// URL');
      return;
    }
    const nextCaps = capabilitiesText
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    let nextOps: Record<string, unknown> | undefined;
    if (service.kind === 'custom') {
      const raw = operationsText.trim();
      if (raw.length > 0) {
        try {
          const parsed = JSON.parse(raw);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            setError('operations must be a JSON object');
            return;
          }
          nextOps = parsed as Record<string, unknown>;
        } catch (e) {
          setError(
            'operations JSON parse error: ' +
              (e instanceof Error ? e.message : String(e)),
          );
          return;
        }
      } else {
        nextOps = {};
      }
    }

    const patch: Partial<Service> = {};
    if (nextName !== service.name) patch.name = nextName;
    if (description !== (service.description ?? '')) patch.description = description;
    if (nextBaseUrl !== service.baseUrl) patch.baseUrl = nextBaseUrl;
    if (nextCaps.join(',') !== (service.capabilities ?? []).join(',')) {
      patch.capabilities = nextCaps;
    }
    if (service.kind === 'custom') {
      const prevOps = service.operations ? JSON.stringify(service.operations) : '';
      const nextOpsStr = nextOps ? JSON.stringify(nextOps) : '';
      if (prevOps !== nextOpsStr) {
        patch.operations = nextOps as Service['operations'];
      }
    }

    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }

    setSaving(true);
    try {
      await serviceRegistry.update(service.id, patch);
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div class="modal-overlay" onClick={onBackdropClick}>
      <div class="modal-panel service-edit-modal">
        <div class="modal-header">Edit service</div>
        <div class="service-edit-readonly">
          <div class="service-edit-ro-row">
            <span class="service-edit-ro-label">id</span>
            <span class="service-edit-ro-value">{service.id}</span>
          </div>
          <div class="service-edit-ro-row">
            <span class="service-edit-ro-label">kind</span>
            <span class="service-edit-kind-badge">{service.kind}</span>
          </div>
          <div class="service-edit-ro-row">
            <span class="service-edit-ro-label">tokenRef</span>
            <span class="service-edit-ro-value">{service.tokenRef}</span>
            <span class="service-edit-ro-hint">edit via Set token button</span>
          </div>
        </div>
        <label class="service-edit-field">
          <span>Name</span>
          <input
            type="text"
            value={name}
            onInput={(e) => setName((e.target as HTMLInputElement).value)}
          />
        </label>
        <label class="service-edit-field">
          <span>Description</span>
          <input
            type="text"
            value={description}
            onInput={(e) => setDescription((e.target as HTMLInputElement).value)}
          />
        </label>
        <label class="service-edit-field">
          <span>Base URL</span>
          <input
            type="text"
            value={baseUrl}
            onInput={(e) => setBaseUrl((e.target as HTMLInputElement).value)}
          />
        </label>
        <label class="service-edit-field">
          <span>Capabilities (one per line)</span>
          <textarea
            rows={4}
            value={capabilitiesText}
            onInput={(e) =>
              setCapabilitiesText((e.target as HTMLTextAreaElement).value)
            }
          />
        </label>
        {service.kind === 'custom' && (
          <label class="service-edit-field">
            <span>Operations map (JSON)</span>
            <textarea
              rows={6}
              value={operationsText}
              onInput={(e) =>
                setOperationsText((e.target as HTMLTextAreaElement).value)
              }
            />
          </label>
        )}
        {error && <div class="service-edit-error">{error}</div>}
        <div class="modal-actions">
          <button type="button" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button
            type="button"
            class="btn-install"
            onClick={() => void onSave()}
            disabled={saving}
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}

interface ServicesDrawerProps {
  open: boolean;
  onClose: () => void;
}

function ServicesDrawer({ open, onClose }: ServicesDrawerProps) {
  const [services, setServices] = useState<Service[]>([]);
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const [rawCaps, setRawCaps] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [corsHint, setCorsHint] = useState<string | null>(null);
  const [hasToken, setHasToken] = useState<Record<string, boolean>>({});
  const [trace, setTrace] = useState<
    ReturnType<typeof getServiceCallTrace>
  >([]);
  const [diagEntries, setDiagEntries] = useState<
    Array<{ ts: number; level: string; tag: string; message: string; data?: unknown }>
  >([]);
  const [traceOpen, setTraceOpen] = useState<boolean>(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const refresh = async () => {
    try {
      const list = await serviceRegistry.list();
      setServices(list);
      const store = (globalThis as any).__tokenStore;
      const { getSettings } = await import('../shared/settings');
      const settings = await getSettings();
      const next: Record<string, boolean> = {};
      for (const s of list) {
        let present = false;
        if (s.tokenRef && store) {
          try {
            if (typeof store.get === 'function') {
              present = typeof store.get(s.tokenRef) === 'string';
            } else if (typeof store.getToken === 'function') {
              present = typeof store.getToken(s.tokenRef) === 'string';
            } else if (store.tokens && typeof store.tokens === 'object') {
              present = typeof store.tokens[s.tokenRef] === 'string';
            }
          } catch {
            present = false;
          }
        }
        if (!present) {
          const t = settings.serviceTokens?.[s.id];
          present = typeof t === 'string' && t.length > 0;
        }
        next[s.id] = present;
      }
      setHasToken(next);
      setTrace(getServiceCallTrace());
      try {
        const g = globalThis as any;
        setDiagEntries(Array.isArray(g.__aiwbLog) ? g.__aiwbLog.slice(-200) : []);
      } catch {
        setDiagEntries([]);
      }
      setError(null);
      // eslint-disable-next-line no-console
      console.debug('[aiwb:ui] refresh', {
        services: list.length,
        trace: getServiceCallTrace().length,
        diag: (globalThis as any).__aiwbLog?.length ?? 0,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    if (!open) return;
    void refresh();
  }, [open]);

  const onCheck = async (id: string) => {
    setBusy(id);
    setError(null);
    setCorsHint(null);
    // eslint-disable-next-line no-console
    console.debug('[aiwb:ui] checkService', id);
    try {
      const res = await runTool('checkService', { id });
      // eslint-disable-next-line no-console
      console.debug('[aiwb:ui] checkService result', id, res);
      const data = (res as { data?: { reachable?: boolean; error?: string } })
        ?.data;
      if (data && data.reachable === false) {
        const msg = data.error || '';
        if (/failed to fetch|networkerror|load failed/i.test(msg)) {
          setCorsHint(
            `Could not reach the host from this page. Add this origin ` +
              `(${window.location.origin}) to the host's allowOrigins setting ` +
              `(aiwb-host config set allowOrigins <origin>).`,
          );
        }
      }
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const onDiscover = async (id: string) => {
    setBusy(id);
    setError(null);
    setCorsHint(null);
    // eslint-disable-next-line no-console
    console.debug('[aiwb:ui] discoverService', id);
    try {
      const service = await serviceRegistry.get(id);
      if (!service) {
        setError('service not found: ' + id);
        return;
      }
      // eslint-disable-next-line no-console
      console.debug('[aiwb:ui] discoverService baseUrl', service.baseUrl);
      const res = await discoverService(service.baseUrl);
      // eslint-disable-next-line no-console
      console.debug('[aiwb:ui] discoverService result', id, res);
      if (!res.ok) {
        if (res.corsError) {
          setCorsHint(
            `Discovery of ${service.baseUrl} was blocked (CORS or host ` +
              `unreachable). Add this origin (${window.location.origin}) to ` +
              `the host's allowOrigins setting, then retry.`,
          );
        } else {
          setError(res.error || 'discovery failed');
        }
        return;
      }
      // NOTE: discovery requires an HTTP baseUrl. A provisioned-host record
      // whose baseUrl is ws:// cannot be probed — the provisioner's
      // register.sh / status.sh now emit endpoint.baseUrl (http://<ip>:<port>)
      // so this path works for freshly provisioned instances.
      const caps = res.data?.capabilities ?? [];
      const rawCaps = res.data?.rawCapabilities ?? caps;
      await serviceRegistry.update(id, {
        capabilities: caps,
        protocolVersion: res.data?.protocolVersion ?? service.protocolVersion,
        status: 'reachable',
        lastSeenAt: Date.now(),
      });
      setRawCaps((m) => ({ ...m, [id]: rawCaps }));
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const onRemove = async (id: string) => {
    if (!confirm(`Remove service "${id}"?`)) return;
    setBusy(id);
    setError(null);
    try {
      await serviceRegistry.remove(id);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const onSetToken = async (id: string) => {
    const token = (tokens[id] ?? '').trim();
    if (!token) return;
    setBusy(id);
    setError(null);
    // eslint-disable-next-line no-console
    console.debug('[aiwb:ui] setToken', id, 'len=' + token.length);
    try {
      await serviceRegistry.setToken(id, token);
      // eslint-disable-next-line no-console
      console.debug('[aiwb:ui] setToken done', id);
      setTokens((t) => ({ ...t, [id]: '' }));
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  if (!open) return null;

  return (
    <aside class="services-drawer" aria-label="Services">
      <header class="services-drawer-header">
        <span>Services</span>
        <button type="button" onClick={onClose} aria-label="Close">
          ×
        </button>
      </header>
      {error && <div class="services-error">{error}</div>}
      {corsHint && <div class="services-cors-hint">{corsHint}</div>}
      {diagEntries.length > 0 && (
        <details
          class="services-trace"
          open={traceOpen}
          onToggle={(e) => setTraceOpen((e.target as HTMLDetailsElement).open)}
        >
          <summary>Diagnostic log ({diagEntries.length})</summary>
          <ul class="services-trace-list">
            {diagEntries
              .slice(-80)
              .reverse()
              .map((d, i) => (
                <li key={i} class="services-trace-item">
                  <div class="services-trace-line">
                    <span class="services-trace-op">{d.tag}</span>{' '}
                    <span class="services-trace-status">{d.level}</span>{' '}
                    <span class="services-trace-ms">
                      {new Date(d.ts).toLocaleTimeString()}
                    </span>
                  </div>
                  <div class="services-trace-url">{d.message}</div>
                  {d.data !== undefined && (
                    <pre class="services-trace-error">
                      {JSON.stringify(d.data, null, 2).slice(0, 600)}
                    </pre>
                  )}
                </li>
              ))}
          </ul>
        </details>
      )}
      {trace.length > 0 && (
        <details
          class="services-trace"
          open={traceOpen}
          onToggle={(e) => setTraceOpen((e.target as HTMLDetailsElement).open)}
        >
          <summary>Recent service calls ({trace.length})</summary>
          <ul class="services-trace-list">
            {trace
              .slice(-20)
              .reverse()
              .map((t, i) => (
                <li key={i} class="services-trace-item">
                  <div class="services-trace-line">
                    <span class="services-trace-op">{t.operation}</span>{' '}
                    <span class="services-trace-status">
                      {t.httpStatus ?? 'ERR'}
                    </span>{' '}
                    <span class="services-trace-ms">{t.durationMs}ms</span>
                  </div>
                  <div class="services-trace-url">{t.url}</div>
                  {t.error && (
                    <div class="services-trace-error">{t.error}</div>
                  )}
                </li>
              ))}
          </ul>
        </details>
      )}
      <div class="services-hint">
        <button
          type="button"
          class="services-refresh"
          onClick={() => void refresh()}
        >
          Refresh
        </button>{' '}
        exec.run / serve.start take <code>command</code> as the executable
        only plus a separate <code>args</code> array (shell:false). Use{' '}
        <code>{'{ command: "sh", args: ["-c", "..."] }'}</code> for shell
        features. For serve.start the host always assigns the port and passes
        it as <code>$PORT</code> — the server must bind <code>$PORT</code>,
        never a literal port (a hardcoded port causes a 504 readiness timeout).
      </div>
      <ul class="services-list">
        {services.map((s) => (
          <li key={s.id} class="services-item">
            <div class="services-item-top">
              <span class="services-name">{s.name}</span>
              <span class={`services-status services-status-${s.status}`}>
                {s.status}
              </span>
            </div>
            <div class="services-item-meta">
              <span class="services-id">{s.id}</span>
              <span class="services-url">{s.baseUrl}</span>
            </div>
            <div class="services-item-meta">
              <span class="services-lastseen">
                {s.lastSeenAt
                  ? `last seen ${new Date(s.lastSeenAt).toLocaleTimeString()}`
                  : 'never seen'}
              </span>
              <span
                class={
                  hasToken[s.id]
                    ? 'services-token-state services-token-state-set'
                    : 'services-token-state services-token-state-missing'
                }
              >
                {hasToken[s.id] ? 'token set' : 'no token'}
              </span>
            </div>
            {rawCaps[s.id] &&
              rawCaps[s.id].join(',') !== s.capabilities.join(',') && (
                <div class="services-item-meta services-normalized-hint">
                  host advertised: {rawCaps[s.id].join(', ')} → normalized to{' '}
                  {s.capabilities.join(', ')}
                </div>
              )}
            <div class="services-item-actions">
              <button
                type="button"
                onClick={() => setEditingId(s.id)}
                disabled={busy === s.id}
                title="Edit name, description, baseUrl, capabilities"
              >
                Edit
              </button>
              <button
                type="button"
                onClick={() => void onDiscover(s.id)}
                disabled={busy === s.id}
                title="GET /.well-known/workbench-host and populate capabilities"
              >
                Discover
              </button>
              <button
                type="button"
                onClick={() => void onCheck(s.id)}
                disabled={busy === s.id}
              >
                Check
              </button>
              <button
                type="button"
                class="services-remove"
                onClick={() => void onRemove(s.id)}
                disabled={busy === s.id}
              >
                Remove
              </button>
            </div>
            <div class="services-token-row">
              <input
                type="password"
                class="services-token-input"
                placeholder="token…"
                value={tokens[s.id] ?? ''}
                onInput={(e) =>
                  setTokens((t) => ({
                    ...t,
                    [s.id]: (e.target as HTMLInputElement).value,
                  }))
                }
              />
              <button
                type="button"
                onClick={() => void onSetToken(s.id)}
                disabled={busy === s.id || !(tokens[s.id] ?? '').trim()}
              >
                Set token
              </button>
            </div>
          </li>
        ))}
        {services.length === 0 && (
          <li class="services-empty">No services registered.</li>
        )}
      </ul>
      {editingId &&
        (() => {
          const svc = services.find((s) => s.id === editingId);
          if (!svc) return null;
          return (
            <ServiceEditModal
              service={svc}
              onClose={() => setEditingId(null)}
              onSaved={() => void refresh()}
            />
          );
        })()}
    </aside>
  );
}

interface ChatPanelProps {
  sidebarOpen?: boolean;
}

export function ChatPanel({ sidebarOpen = true }: ChatPanelProps = {}) {
  const [chats, setChats] = useState<ChatRecord[]>([]);
  const [currentChatId, setCurrentChatId] = useState<string | null>(null);
  const [currentChat, setCurrentChat] = useState<ChatRecord | null>(null);
  const [inputText, setInputText] = useState<string>('');
  const [isStreaming, setIsStreaming] = useState<boolean>(false);
  const [showJump, setShowJump] = useState<boolean>(false);
  const [servicesOpen, setServicesOpen] = useState<boolean>(false);
  const [provisionApprovedForChat, setProvisionApprovedForChat] =
    useState<boolean>(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const messages: ChatMessage[] = currentChat?.messages ?? [];

  const refreshChats = async () => {
    const list = await listChats();
    setChats(list);
    return list;
  };

  const loadChat = async (id: string) => {
    const list = await refreshChats();
    const found = list.find((c) => c.id === id) ?? null;
    setCurrentChatId(found?.id ?? null);
    setCurrentChat(found);
  };

  useEffect(() => {
    void (async () => {
      const list = await listChats();
      if (list.length === 0) {
        const fresh = await createChat();
        setChats([fresh]);
        setCurrentChatId(fresh.id);
        setCurrentChat(fresh);
      } else {
        setChats(list);
        setCurrentChatId(list[0].id);
        setCurrentChat(list[0]);
      }
    })();
  }, []);

  const persistChat = async (record: ChatRecord) => {
    await saveChat(record);
    setCurrentChat(record);
    await refreshChats();
  };

  const setMessages = (
    updater: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[]),
  ) => {
    setCurrentChat((prev) => {
      if (!prev) return prev;
      const prevMsgs = prev.messages;
      const nextMsgs =
        typeof updater === 'function' ? updater(prevMsgs) : updater;
      return { ...prev, messages: nextMsgs };
    });
  };

  const handleSwitch = async (id: string) => {
    if (isStreaming) return;
    setProvisionApprovedForChat(false);
    await loadChat(id);
  };

  const handleNew = async () => {
    if (isStreaming) return;
    setProvisionApprovedForChat(false);
    const fresh = await createChat();
    await refreshChats();
    setCurrentChatId(fresh.id);
    setCurrentChat(fresh);
  };

  const handleDelete = async (id: string) => {
    if (isStreaming) return;
    await deleteChat(id);
    const list = await refreshChats();
    if (list.length === 0) {
      const fresh = await createChat();
      setChats([fresh]);
      setCurrentChatId(fresh.id);
      setCurrentChat(fresh);
      return;
    }
    if (id === currentChatId) {
      setCurrentChatId(list[0].id);
      setCurrentChat(list[0]);
    }
  };

  const handleRename = async (id: string, title: string) => {
    const list = await listChats();
    const target = list.find((c) => c.id === id);
    if (!target) return;
    await saveChat({ ...target, title });
    await refreshChats();
    if (id === currentChatId) {
      setCurrentChat({ ...target, title });
    }
  };

  const updateToolCallConfirmation = (
    msgIdx: number,
    callIdx: number,
    patch: Partial<ChatToolCall>,
  ) => {
    setMessages((prev) => {
      const next = prev.slice();
      const msg = next[msgIdx];
      if (!msg || !msg.toolCalls) return prev;
      const calls = msg.toolCalls.slice();
      calls[callIdx] = { ...calls[callIdx], ...patch };
      next[msgIdx] = { ...msg, toolCalls: calls };
      return next;
    });
  };

  const handleInstall = async (msgIdx: number, callIdx: number) => {
    const msg = messages[msgIdx];
    const call = msg?.toolCalls?.[callIdx];
    const data = (call?.result as { data?: Record<string, unknown> } | undefined)
      ?.data;
    if (!data) return;
    const manifest = data.manifest as SandboxManifest;
    const script = data.script as string;
    try {
      const installed = await registry.register({ manifest, script });
      updateToolCallConfirmation(msgIdx, callIdx, {
        confirmation: 'installed',
        installedId: installed.id,
      });
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      updateToolCallConfirmation(msgIdx, callIdx, {
        confirmation: 'rejected',
        installedId: `error: ${m}`,
      });
    }
  };

  const handleReject = (msgIdx: number, callIdx: number) => {
    updateToolCallConfirmation(msgIdx, callIdx, { confirmation: 'rejected' });
  };

  const handleProvisionApprove = async (
    msgIdx: number,
    callIdx: number,
    allowForChat = false,
  ) => {
    const key = `${msgIdx}:${callIdx}`;
    if (approvingRef.current.has(key)) return;
    const msg = messages[msgIdx];
    const call = msg?.toolCalls?.[callIdx];
    const data = (call?.result as { data?: Record<string, unknown> } | undefined)
      ?.data;
    if (!data) return;
    if (call?.confirmation && call.confirmation !== 'pending') return;
    approvingRef.current.add(key);
    if (allowForChat) {
      setProvisionApprovedForChat(true);
    }
    // eslint-disable-next-line no-console
    console.debug('[aiwb:ui] provisionHost approved', data);
    updateToolCallConfirmation(msgIdx, callIdx, {
      confirmation: 'installed',
      installedId: 'provisioning…',
    });
    try {
      const res = await runTool('provisionHost', {
        provisionerId: data.provisionerId,
        imageId: data.imageId,
        size: data.size,
        name: data.name,
        capabilities: data.capabilities,
        autoDestroyAfterSec: data.autoDestroyAfterSec,
        approved: true,
      });
      // eslint-disable-next-line no-console
      console.debug('[aiwb:ui] provisionHost result', res);
      updateToolCallConfirmation(msgIdx, callIdx, {
        result: res,
        confirmation: res.ok ? 'installed' : 'rejected',
        installedId: res.ok ? undefined : res.error ? `error: ${res.error}` : undefined,
      });
      // Feed the result back whether it succeeded or failed. The history
      // builder includes a compact tool-call summary, so the model sees
      // "[tool provisionHost(...) -> executed|failed]" and does not re-emit
      // the same call. Feeding back a failure is safe now that the summary
      // exists — the model knows the call already ran and reports the error
      // instead of re-rendering the approval card.
      await feedApprovalResultToChat(
        `Approved: provisionHost ${String(data.imageId ?? '')}/${String(
          data.size ?? '',
        )} as ${String(data.name ?? '')}. Result: ${JSON.stringify(res).slice(
          0,
          2000,
        )}`,
      );
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      // eslint-disable-next-line no-console
      console.error('[aiwb:ui] provisionHost threw', err);
      updateToolCallConfirmation(msgIdx, callIdx, {
        result: { ok: false, error: m },
        confirmation: 'rejected',
        installedId: `error: ${m}`,
      });
      await feedApprovalResultToChat(
        `Approved: provisionHost ${String(data.imageId ?? '')}/${String(
          data.size ?? '',
        )} THREW. Error: ${m}`,
      );
    } finally {
      approvingRef.current.delete(key);
    }
  };

  // Re-entry guard for approval clicks. `messages` is a stale snapshot inside
  // the click handler (setMessages is async), so the `confirmation !== 'pending'`
  // check below is not enough on its own — a double-click fires two handlers
  // that both read the same stale snapshot. This Set is keyed by
  // `${msgIdx}:${callIdx}` and is checked/set synchronously before any await.
  const approvingRef = useRef<Set<string>>(new Set());

  const handleServiceApprove = async (msgIdx: number, callIdx: number) => {
    const key = `${msgIdx}:${callIdx}`;
    if (approvingRef.current.has(key)) {
      // eslint-disable-next-line no-console
      console.debug('[aiwb:ui] callService approve ignored (already in flight)', key);
      return;
    }
    const msg = messages[msgIdx];
    const call = msg?.toolCalls?.[callIdx];
    const data = (call?.result as { data?: Record<string, unknown> } | undefined)
      ?.data;
    if (!data) return;
    if (call?.confirmation && call.confirmation !== 'pending') {
      // eslint-disable-next-line no-console
      console.debug('[aiwb:ui] callService approve ignored (not pending)', key, call.confirmation);
      return;
    }
    approvingRef.current.add(key);
    // eslint-disable-next-line no-console
    console.debug('[aiwb:ui] callService approved', data);
    // Mark the card as "running" immediately so a double-click can't fire
    // two approved calls, and so the user sees the click registered.
    updateToolCallConfirmation(msgIdx, callIdx, {
      confirmation: 'installed',
      installedId: 'running…',
    });
    try {
      const res = await runTool('callService', {
        id: data.id,
        operation: data.operation,
        args: data.args,
        approved: true,
      });
      // eslint-disable-next-line no-console
      console.debug('[aiwb:ui] callService result', res);
      // If the approved call itself failed (e.g. capability gate rejected
      // workspaces.create because the service record's capability list is
      // stale), surface the failure in the card instead of marking it
      // "executed ✓" — the old code set confirmation:'installed' even when
      // res.ok was false, so the UI showed a green checkmark for a rejected
      // call and the user thought it had run.
      if (res.ok) {
        updateToolCallConfirmation(msgIdx, callIdx, {
          result: res,
          confirmation: 'installed',
          installedId: undefined,
        });
        // Feed the result back so the model can continue. The history
        // builder now includes a compact tool-call summary, so the model
        // sees "[tool callService(...) -> executed]" and does NOT re-emit
        // the same call. Without that summary the model saw only its own
        // text ("Now there's a real approval card...") and either re-emitted
        // the call (duplicate card) or just *said* a card existed without
        // emitting one (user sees nothing).
        await feedApprovalResultToChat(
          `Approved: callService ${String(data.operation ?? '')} on ${String(
            data.id ?? '',
          )}. Result: ${JSON.stringify(res).slice(0, 2000)}`,
        );
      } else {
        updateToolCallConfirmation(msgIdx, callIdx, {
          result: res,
          confirmation: 'rejected',
          installedId: res.error ? `error: ${res.error}` : undefined,
        });
        // Feed the failure back too. Previously only res.ok was fed back, so
        // when the approved call failed (e.g. HTTP 400 bind_not_loopback from
        // serve.start) the model never learned the outcome and kept saying
        // "waiting for your approval" / "nothing has started yet" while the
        // user had already clicked Approve. The user saw the card flip to
        // "failed: error: HTTP 400 ..." but the AI's next turn was blind to
        // it. Feed the failure so the model can report it and continue.
        await feedApprovalResultToChat(
          `Approved: callService ${String(data.operation ?? '')} on ${String(
            data.id ?? '',
          )} FAILED. Result: ${JSON.stringify(res).slice(0, 2000)}`,
        );
      }
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      // eslint-disable-next-line no-console
      console.error('[aiwb:ui] callService threw', err);
      updateToolCallConfirmation(msgIdx, callIdx, {
        result: { ok: false, error: m },
        confirmation: 'rejected',
        installedId: `error: ${m}`,
      });
      await feedApprovalResultToChat(
        `Approved: callService ${String(data.operation ?? '')} on ${String(
          data.id ?? '',
        )} THREW. Error: ${m}`,
      );
    } finally {
      approvingRef.current.delete(key);
    }
  };

  const handleRunApprove = async (msgIdx: number, callIdx: number) => {
    const key = `${msgIdx}:${callIdx}`;
    if (approvingRef.current.has(key)) return;
    const msg = messages[msgIdx];
    const call = msg?.toolCalls?.[callIdx];
    const data = (call?.result as { data?: Record<string, unknown> } | undefined)
      ?.data;
    if (!data) return;
    if (call?.confirmation && call.confirmation !== 'pending') return;
    approvingRef.current.add(key);
    const sandboxId = data.sandboxId as string;
    const params = (data.params as Record<string, unknown>) ?? {};
    const prompt = (data.prompt as string) ?? '';
    updateToolCallConfirmation(msgIdx, callIdx, {
      confirmation: 'installed',
      installedId: 'running…',
    });
    try {
      const res = await runTool('enqueueTask', {
        sandboxId,
        params,
        prompt,
        approved: true,
      });
      updateToolCallConfirmation(msgIdx, callIdx, {
        result: res,
        confirmation: res.ok ? 'installed' : 'rejected',
        installedId: res.ok ? undefined : res.error ? `error: ${res.error}` : undefined,
      });
      await feedApprovalResultToChat(
        `Approved: enqueueTask ${sandboxId}. Result: ${JSON.stringify(res).slice(
          0,
          2000,
        )}`,
      );
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      updateToolCallConfirmation(msgIdx, callIdx, {
        result: { ok: false, error: m },
        confirmation: 'rejected',
        installedId: `error: ${m}`,
      });
      await feedApprovalResultToChat(
        `Approved: enqueueTask ${sandboxId} THREW. Error: ${m}`,
      );
    } finally {
      approvingRef.current.delete(key);
    }
  };

  const scrollToBottom = () => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    setShowJump(false);
  };

  const onMessagesScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowJump(distance > 120);
  };

  const autoGrow = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 220)}px`;
  };

  useEffect(() => {
    autoGrow();
  }, [inputText]);

  const appendDeltaToLastAssistant = (delta: string) => {
    setMessages((prev) => {
      const next = prev.slice();
      for (let i = next.length - 1; i >= 0; i -= 1) {
        if (next[i].role === 'assistant') {
          next[i] = { ...next[i], content: next[i].content + delta };
          break;
        }
      }
      return next;
    });
    scrollToBottom();
  };

  // Deep-equal on JSON-serializable args. Used to match a re-emitted tool
  // call (same name + same args) to an existing entry so we update it in
  // place instead of appending a duplicate pending card.
  const argsEqual = (a: unknown, b: unknown): boolean => {
    try {
      return JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
    } catch {
      return false;
    }
  };

  const appendToolCallToLastAssistant = (call: ChatToolCall) => {
    setMessages((prev) => {
      const next = prev.slice();
      for (let i = next.length - 1; i >= 0; i -= 1) {
        if (next[i].role === 'assistant') {
          const existing = next[i].toolCalls ?? [];
          // Dedupe: if the last assistant message already has a toolCall with
          // the same name and deep-equal args, update it in place rather than
          // appending a new pending entry. Without this, a model that re-emits
          // an identical callService after an approval re-renders the approval
          // card (the "repeated approval cards" loop).
          const dupIdx = existing.findIndex(
            (c) => c.name === call.name && argsEqual(c.args, call.args),
          );
          if (dupIdx >= 0) {
            const calls = existing.slice();
            const prevCall = calls[dupIdx];
            // Never downgrade an already-resolved card back to pending.
            const keepResolved =
              prevCall.confirmation === 'installed' ||
              prevCall.confirmation === 'rejected';
            calls[dupIdx] = {
              ...prevCall,
              args: call.args,
              result: keepResolved ? prevCall.result : call.result,
            };
            next[i] = { ...next[i], toolCalls: calls };
            break;
          }
          next[i] = { ...next[i], toolCalls: [...existing, call] };
          console.log(
            'toolCall appended:',
            call.name,
            'total now:',
            next[i].toolCalls!.length,
          );
          break;
        }
      }
      return next;
    });
  };

  const updateLastToolCall = (
    name: string,
    result: unknown,
    args?: Record<string, unknown>,
  ) => {
    setMessages((prev) => {
      const next = prev.slice();
      for (let i = next.length - 1; i >= 0; i -= 1) {
        if (next[i].role === 'assistant' && next[i].toolCalls) {
          const calls = next[i].toolCalls!.slice();
          // Match by name + args when args are supplied so a re-emitted
          // identical call updates the existing entry instead of appending a
          // new pending one. Fall back to name-only when args are absent.
          let matched = false;
          for (let j = calls.length - 1; j >= 0; j -= 1) {
            if (calls[j].name !== name) continue;
            if (args !== undefined && !argsEqual(calls[j].args, args)) continue;
            if (calls[j].result === 'pending') {
              calls[j] = { ...calls[j], result };
              matched = true;
              break;
            }
          }
          if (!matched && args !== undefined) {
            for (let j = calls.length - 1; j >= 0; j -= 1) {
              if (calls[j].name === name && calls[j].result === 'pending') {
                calls[j] = { ...calls[j], result };
                break;
              }
            }
          }
          next[i] = { ...next[i], toolCalls: calls };
          break;
        }
      }
      return next;
    });
  };

  // Feed an approval result back into the conversation as a synthetic user
  // turn so the model sees what actually happened after the user clicked
  // Approve. Without this the AI never learns the call ran and keeps saying
  // "waiting for your approval" — the user had to type "approved" by hand.
  //
  // IMPORTANT: `currentChat` is a stale closure snapshot inside the click
  // handler (setMessages/setCurrentChat are async). Reading `currentChat`
  // here after an await can see the pre-approval record, so the synthetic
  // turn is appended to a stale message list and then overwritten by the
  // next persistChat — the model never sees the "Approved: ..." turn and
  // keeps saying "waiting for your approval". Use a functional update to
  // read the LATEST chat record instead of the closure snapshot.
  const feedApprovalResultToChat = async (text: string) => {
    if (isStreaming) {
      // A turn is already in flight; queue the note as a plain user message
      // so it lands in history for the next turn. Use the functional form
      // so we append to the latest messages, not a stale snapshot.
      let queued: ChatRecord | null = null;
      setCurrentChat((prev) => {
        if (!prev) return prev;
        const note: ChatMessage = { role: 'user', content: text, ts: Date.now() };
        queued = { ...prev, messages: [...prev.messages, note] };
        return queued;
      });
      if (queued) await persistChat(queued);
      return;
    }
    await sendWithText(text);
  };

  const send = async () => {
    const text = inputText.trim();
    if (!text || isStreaming || !currentChat) return;
    await sendWithText(text);
  };

  const sendWithText = async (text: string) => {
    if (!text || isStreaming || !currentChat) return;

    // Read the LATEST chat record, not the closure snapshot. `currentChat`
    // is stale inside an approval click handler (setCurrentChat is async),
    // so building `history` and `baseChat` from it drops the just-appended
    // "Approved: ..." turn and the model never sees the approval result.
    // Use a functional update to capture the freshest record synchronously.
    let latestChat: ChatRecord | null = null;
    setCurrentChat((prev) => {
      latestChat = prev;
      return prev;
    });
    const chatForTurn = latestChat ?? currentChat;
    const turnMessages = chatForTurn.messages;
    // Expose the current chat id to tools (getRecentCalls reads the chat
    // record to recall past tool calls). Set before runBridge so the tool
    // queries the right chat.
    setToolChatId(chatForTurn.id);

    // Include a compact summary of prior tool calls in the history so the
    // model knows what it already did. Without this, after an approval the
    // model sees only its own text ("Now there's a real approval card...")
    // and re-emits the same callService — or worse, just *says* a card
    // exists without emitting a tool call, so no card renders and the user
    // sees nothing. The summary is appended to the assistant content so the
    // model can see "I already called callService(serve.start) and it
    // returned requiresConfirmation" and not repeat itself.
    const history = turnMessages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => {
        let content = m.content;
        if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
          const summaries = m.toolCalls.map((tc) => {
            const r = tc.result as
              | { ok?: boolean; data?: Record<string, unknown>; error?: string }
              | undefined;
            const d = r?.data;
            const state =
              tc.confirmation === 'installed'
                ? 'executed'
                : tc.confirmation === 'rejected'
                  ? 'rejected'
                  : d?.requiresConfirmation === true
                    ? 'awaiting_approval'
                    : r?.ok === false
                      ? `failed: ${r.error ?? 'unknown'}`
                      : 'done';
            return `[tool ${tc.name}(${JSON.stringify(tc.args).slice(0, 120)}) -> ${state}]`;
          });
          content = `${content}\n${summaries.join('\n')}`.trim();
        }
        return { role: m.role as 'user' | 'assistant', content };
      });

    const now = Date.now();
    const userMsg: ChatMessage = { role: 'user', content: text, ts: now };
    const assistantMsg: ChatMessage = {
      role: 'assistant',
      content: '',
      ts: now + 1,
    };

    const baseChat: ChatRecord = {
      ...chatForTurn,
      title:
        chatForTurn.title === 'New chat' || chatForTurn.title === ''
          ? text.slice(0, 40)
          : chatForTurn.title,
      messages: [...turnMessages, userMsg, assistantMsg],
    };

    setCurrentChat(baseChat);
    if (inputText.trim() === text) setInputText('');
    setIsStreaming(true);
    scrollToBottom();
    await persistChat(baseChat);

    try {
      const result = await runBridge(text, {
        history,
        onDelta: (d) => appendDeltaToLastAssistant(d),
        onToolCall: (name, args) =>
          appendToolCallToLastAssistant({ name, args, result: 'pending' }),
        onToolResult: (name, res) => updateLastToolCall(name, res),
      });

      // Guard against the model claiming an approval card exists when it
      // never emitted a tool call. This is the "I don't see a serve.start
      // call to approve" bug: the model's text says "Now there's a real
      // approval card: serve.start..." but result.toolCalls is empty, so no
      // card renders and the user sees nothing. Detect it and surface a
      // visible error instead of a phantom card.
      const claimsApproval =
        /\b(approval card|awaiting (your )?approval|waiting for (your )?approval|approve (it|this|the call))\b/i.test(
          result.content || '',
        );
      const hasPendingCall = result.toolCalls.some((c) => {
        const d = (c.result as { data?: Record<string, unknown> } | undefined)
          ?.data;
        return d?.requiresConfirmation === true;
      });
      if (claimsApproval && !hasPendingCall) {
        // eslint-disable-next-line no-console
        console.warn(
          '[aiwb:ui] model claimed an approval card but emitted no pending tool call',
          { content: result.content, toolCalls: result.toolCalls },
        );
        // The model narrated an approval card ("awaiting your approval",
        // "Now there's a real approval card: serve.start...") but emitted no
        // tool call, so no card renders and the user sees nothing. This is
        // the "I don't see a serve.start call to approve" bug. Recover by
        // parsing the tool call out of the text and executing it so the
        // approval card actually appears.
        const recovered = extractToolCallsFromText(result.content || '');
        if (recovered.length > 0) {
          // eslint-disable-next-line no-console
          console.warn(
            '[aiwb:ui] recovered tool call(s) from text',
            recovered.map((c) => c.name),
          );
          for (const rc of recovered) {
            appendToolCallToLastAssistant({
              name: rc.name,
              args: rc.args,
              result: 'pending',
            });
            try {
              const toolRes = await runTool(rc.name, rc.args);
              updateLastToolCall(rc.name, toolRes, rc.args);
              result.toolCalls.push({
                name: rc.name,
                args: rc.args,
                result: toolRes,
              });
            } catch (e) {
              const m = e instanceof Error ? e.message : String(e);
              updateLastToolCall(rc.name, { ok: false, error: m }, rc.args);
            }
          }
        }
      }

      let finalChat: ChatRecord | null = null;
      setCurrentChat((prev) => {
        if (!prev) return prev;
        const next = prev.messages.slice();
        for (let i = next.length - 1; i >= 0; i -= 1) {
          if (next[i].role === 'assistant') {
            const prevCalls = next[i].toolCalls ?? [];
            const finalCalls = result.toolCalls.map((c) => ({
              name: c.name,
              args: c.args,
              result: c.result,
            }));
            // Preserve any confirmation state already set on matching calls.
            // Match by name + deep-equal args (not just name) so a re-emitted
            // identical callService keeps its 'installed'/'rejected' state
            // instead of re-rendering as pending. Never downgrade an existing
            // 'installed'/'rejected' back to pending.
            const merged = finalCalls.map((fc) => {
              const existing = prevCalls.find(
                (pc) => pc.name === fc.name && argsEqual(pc.args, fc.args),
              );
              if (existing && existing.confirmation) {
                return {
                  ...fc,
                  confirmation: existing.confirmation,
                  installedId: existing.installedId,
                };
              }
              return fc;
            });
            // Also keep any prior toolCalls that the model did NOT re-emit
            // this turn. Without this, a turn that emits no tool calls (e.g.
            // the model just replies with text after an approval) wipes the
            // approval card's resolved state from the message — the card
            // disappears and the user loses the record of what ran. Preserve
            // prior calls that aren't in `merged` (matched by name+args).
            const preserved = prevCalls.filter(
              (pc) =>
                !merged.some(
                  (fc) => fc.name === pc.name && argsEqual(fc.args, pc.args),
                ),
            );
            next[i] = {
              ...next[i],
              content: result.content,
              toolCalls: [...preserved, ...merged],
            };
            break;
          }
        }
        finalChat = { ...prev, messages: next };
        return finalChat;
      });
      if (finalChat) await persistChat(finalChat);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      let errChat: ChatRecord | null = null;
      setCurrentChat((prev) => {
        if (!prev) return prev;
        const next = prev.messages.slice();
        for (let i = next.length - 1; i >= 0; i -= 1) {
          if (next[i].role === 'assistant') {
            next[i] = { ...next[i], content: `Error: ${msg}` };
            break;
          }
        }
        errChat = { ...prev, messages: next };
        return errChat;
      });
      if (errChat) await persistChat(errChat);
    } finally {
      setIsStreaming(false);
      scrollToBottom();
    }
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      void send();
    }
  };

  const clearChat = async () => {
    if (isStreaming || !currentChat) return;
    if (messages.length === 0) return;
    setProvisionApprovedForChat(false);
    if (
      !confirm(
        `Clear all ${messages.length} message${
          messages.length === 1 ? '' : 's'
        } in this chat? This cannot be undone.`,
      )
    ) {
      return;
    }
    const cleared: ChatRecord = { ...currentChat, messages: [] };
    setCurrentChat(cleared);
    await persistChat(cleared);
  };

  return (
    <div class="chat-shell">
      {sidebarOpen && (
        <ChatsSidebar
          chats={chats}
          currentId={currentChatId}
          busy={isStreaming}
          onSwitch={(id) => void handleSwitch(id)}
          onNew={() => void handleNew()}
          onDelete={(id) => void handleDelete(id)}
          onRename={(id, title) => void handleRename(id, title)}
        />
      )}
      <div class="chat-main">
    <div class="chat-panel">
      <div class="chat-toolbar">
        <span class="chat-toolbar-title">
          {currentChat?.title || 'New chat'}
        </span>
        <details class="chat-overflow">
          <summary aria-label="Chat actions" title="Chat actions">
            ⋯
          </summary>
          <div class="chat-overflow-menu">
            <button
              type="button"
              onClick={() => setServicesOpen((v) => !v)}
            >
              Services
            </button>
            <button
              type="button"
              class="chat-overflow-danger"
              onClick={() => void clearChat()}
              disabled={isStreaming || messages.length === 0}
            >
              Clear chat
            </button>
          </div>
        </details>
      </div>
      <div class="chat-messages-wrap">
      <div
        class="chat-messages"
        ref={listRef}
        onScroll={onMessagesScroll}
      >
        {messages.map((m, idx) => (
          <div key={idx} class={`chat-msg chat-msg-${m.role}`}>
            <div class="chat-bubble">
              <LinkifiedText text={m.content} />
            </div>
            {m.toolCalls && m.toolCalls.length > 0 && (
              <div class="chat-toolcalls">
                {m.toolCalls.map((tc, j) => {
                  const resultData = (
                    tc.result as { data?: Record<string, unknown> } | undefined
                  )?.data;
                  const needsConfirm =
                    tc.name === 'createSandbox' &&
                    resultData?.requiresConfirmation === true;
                  const needsRunConfirm =
                    tc.name === 'enqueueTask' &&
                    resultData?.requiresConfirmation === true &&
                    resultData?.action === 'run';
                  const needsProvisionConfirm =
                    tc.name === 'provisionHost' &&
                    resultData?.requiresConfirmation === true &&
                    resultData?.action === 'provisionHost';
                  const needsServiceConfirm =
                    tc.name === 'callService' &&
                    resultData?.requiresConfirmation === true &&
                    resultData?.action === 'callService';
                  const confirmation = tc.confirmation ?? 'pending';
                  return (
                    <div key={j} class="chat-toolcall-wrapper">
                      <details class="chat-toolcall">
                        <summary>
                          {tc.name}({JSON.stringify(tc.args).slice(0, 60)})
                        </summary>
                        <pre>args: {JSON.stringify(tc.args, null, 2)}</pre>
                        <pre>
                          result:{' '}
                          {JSON.stringify(tc.result, null, 2).slice(0, 500)}
                        </pre>
                      </details>
                      {needsConfirm && confirmation === 'pending' && (
                        <SandboxPreview
                          manifest={resultData!.manifest as SandboxManifest}
                          script={resultData!.script as string}
                          byteSize={resultData!.byteSize as number}
                          scriptLineCount={
                            resultData!.scriptLineCount as number
                          }
                          onInstall={() => void handleInstall(idx, j)}
                          onReject={() => handleReject(idx, j)}
                        />
                      )}
                      {needsConfirm && confirmation === 'installed' && (
                        <div class="chat-toolcall-status">
                          installed ✓ {tc.installedId}
                        </div>
                      )}
                      {needsConfirm && confirmation === 'rejected' && (
                        <div class="chat-toolcall-status">
                          rejected by user
                        </div>
                      )}
                      {needsRunConfirm && confirmation === 'pending' && (
                        <RunApprovalCard
                          sandboxId={resultData!.sandboxId as string}
                          permissions={
                            (resultData!.permissions as string[]) ?? []
                          }
                          riskyPermissions={
                            (resultData!.riskyPermissions as string[]) ?? []
                          }
                          params={
                            (resultData!.params as Record<string, unknown>) ??
                            {}
                          }
                          prompt={(resultData!.prompt as string) ?? ''}
                          onApprove={() => void handleRunApprove(idx, j)}
                          onReject={() => handleReject(idx, j)}
                        />
                      )}
                      {needsRunConfirm && confirmation === 'installed' && (
                        <div class="chat-toolcall-status">
                          {tc.installedId === 'running…'
                            ? 'running…'
                            : (
                              <>
                                ran ✓{' '}
                                {JSON.stringify(
                                  (tc.result as { data?: unknown } | undefined)?.data,
                                ).slice(0, 300)}
                              </>
                            )}
                        </div>
                      )}
                      {needsRunConfirm && confirmation === 'rejected' && (
                        <div class="chat-toolcall-status">
                          rejected by user
                        </div>
                      )}
                      {needsProvisionConfirm &&
                        confirmation === 'pending' &&
                        !provisionApprovedForChat && (
                          <ProvisionApprovalCard
                            provisionerId={resultData!.provisionerId as string}
                            imageId={resultData!.imageId as string}
                            size={resultData!.size as string}
                            name={resultData!.name as string}
                            costPerHour={
                              typeof resultData!.costPerHour === 'number'
                                ? (resultData!.costPerHour as number)
                                : undefined
                            }
                            onApprove={() =>
                              void handleProvisionApprove(idx, j)
                            }
                            onReject={() => handleReject(idx, j)}
                            onAllowForChat={() =>
                              void handleProvisionApprove(idx, j, true)
                            }
                          />
                        )}
                      {needsProvisionConfirm && confirmation === 'installed' && (
                        <div class="chat-toolcall-status">
                          {tc.installedId === 'provisioning…'
                            ? 'provisioning…'
                            : (
                              <>
                                provisioned ✓{' '}
                                {JSON.stringify(
                                  (tc.result as { data?: unknown } | undefined)?.data,
                                ).slice(0, 300)}
                              </>
                            )}
                        </div>
                      )}
                      {needsProvisionConfirm && confirmation === 'rejected' && (
                        <div class="chat-toolcall-status">
                          rejected by user
                        </div>
                      )}
                      {needsServiceConfirm && confirmation === 'pending' && (
                        <div class="chat-toolcall-status chat-toolcall-status-pending">
                          awaiting approval —{' '}
                          {String(resultData!.operation ?? '')} on{' '}
                          {String(resultData!.id ?? '')} (not executed yet)
                          <button
                            type="button"
                            class="btn-allow"
                            onClick={() => void handleServiceApprove(idx, j)}
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            class="btn-reject"
                            onClick={() => handleReject(idx, j)}
                          >
                            Reject
                          </button>
                        </div>
                      )}
                      {needsServiceConfirm && confirmation === 'installed' && (
                        <div class="chat-toolcall-status">
                          {tc.installedId === 'running…'
                            ? 'running…'
                            : (
                              <>
                                executed ✓{' '}
                                {JSON.stringify(
                                  (tc.result as { data?: unknown } | undefined)?.data,
                                ).slice(0, 300)}
                              </>
                            )}
                        </div>
                      )}
                      {needsServiceConfirm && confirmation === 'rejected' && (
                        <div class="chat-toolcall-status">
                          {tc.installedId
                            ? `failed: ${tc.installedId}`
                            : 'rejected by user'}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ))}
        {isStreaming && <div class="chat-loading">…</div>}
      </div>
      {showJump && (
        <button
          type="button"
          class="chat-jump"
          onClick={scrollToBottom}
          aria-label="Scroll to bottom"
        >
          ↓ Latest
        </button>
      )}
      </div>
      <div class="chat-input">
        <textarea
          ref={textareaRef}
          value={inputText}
          onInput={(e) => setInputText((e.target as HTMLTextAreaElement).value)}
          onKeyDown={onKeyDown}
          placeholder="Message… (Enter to send, Shift+Enter for newline)"
          rows={1}
          disabled={isStreaming}
        />
        <button
          type="button"
          class="chat-send"
          onClick={() => void send()}
          disabled={isStreaming || inputText.trim().length === 0}
        >
          {isStreaming ? '…' : 'Send'}
        </button>
      </div>
    </div>
      </div>
      <ServicesDrawer
        open={servicesOpen}
        onClose={() => setServicesOpen(false)}
      />
    </div>
  );
}