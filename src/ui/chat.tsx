import { useEffect, useRef, useState } from 'preact/hooks';
import { runBridge } from '../ai/bridge';
import { runTool } from '../ai/tools';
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
      setError(null);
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
    try {
      const res = await runTool('checkService', { id });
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
    try {
      const service = await serviceRegistry.get(id);
      if (!service) {
        setError('service not found: ' + id);
        return;
      }
      const res = await discoverService(service.baseUrl);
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
    try {
      await serviceRegistry.setToken(id, token);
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
      {trace.length > 0 && (
        <details class="services-trace">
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
    const msg = messages[msgIdx];
    const call = msg?.toolCalls?.[callIdx];
    const data = (call?.result as { data?: Record<string, unknown> } | undefined)
      ?.data;
    if (!data) return;
    if (allowForChat) {
      setProvisionApprovedForChat(true);
    }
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
      updateToolCallConfirmation(msgIdx, callIdx, {
        result: res,
        confirmation: 'installed',
      });
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      updateToolCallConfirmation(msgIdx, callIdx, {
        result: { ok: false, error: m },
        confirmation: 'rejected',
      });
    }
  };

  const handleRunApprove = async (msgIdx: number, callIdx: number) => {
    const msg = messages[msgIdx];
    const call = msg?.toolCalls?.[callIdx];
    const data = (call?.result as { data?: Record<string, unknown> } | undefined)
      ?.data;
    if (!data) return;
    const sandboxId = data.sandboxId as string;
    const params = (data.params as Record<string, unknown>) ?? {};
    const prompt = (data.prompt as string) ?? '';
    try {
      const res = await runTool('enqueueTask', {
        sandboxId,
        params,
        prompt,
        approved: true,
      });
      updateToolCallConfirmation(msgIdx, callIdx, {
        result: res,
        confirmation: 'installed',
      });
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      updateToolCallConfirmation(msgIdx, callIdx, {
        result: { ok: false, error: m },
        confirmation: 'rejected',
      });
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

  const appendToolCallToLastAssistant = (call: ChatToolCall) => {
    setMessages((prev) => {
      const next = prev.slice();
      for (let i = next.length - 1; i >= 0; i -= 1) {
        if (next[i].role === 'assistant') {
          const existing = next[i].toolCalls ?? [];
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

  const updateLastToolCall = (name: string, result: unknown) => {
    setMessages((prev) => {
      const next = prev.slice();
      for (let i = next.length - 1; i >= 0; i -= 1) {
        if (next[i].role === 'assistant' && next[i].toolCalls) {
          const calls = next[i].toolCalls!.slice();
          for (let j = calls.length - 1; j >= 0; j -= 1) {
            if (calls[j].name === name && calls[j].result === 'pending') {
              calls[j] = { ...calls[j], result };
              break;
            }
          }
          next[i] = { ...next[i], toolCalls: calls };
          break;
        }
      }
      return next;
    });
  };

  const send = async () => {
    const text = inputText.trim();
    if (!text || isStreaming || !currentChat) return;

    const history = messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));

    const now = Date.now();
    const userMsg: ChatMessage = { role: 'user', content: text, ts: now };
    const assistantMsg: ChatMessage = {
      role: 'assistant',
      content: '',
      ts: now + 1,
    };

    const baseChat: ChatRecord = {
      ...currentChat,
      title:
        currentChat.title === 'New chat' || currentChat.title === ''
          ? text.slice(0, 40)
          : currentChat.title,
      messages: [...currentChat.messages, userMsg, assistantMsg],
    };

    setCurrentChat(baseChat);
    setInputText('');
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
            // Preserve any confirmation state already set on matching calls
            const merged = finalCalls.map((fc, k) => {
              const existing = prevCalls[k];
              if (
                existing &&
                existing.name === fc.name &&
                existing.confirmation
              ) {
                return {
                  ...fc,
                  confirmation: existing.confirmation,
                  installedId: existing.installedId,
                };
              }
              return fc;
            });
            next[i] = {
              ...next[i],
              content: result.content,
              toolCalls: merged,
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
                          ran ✓{' '}
                          {JSON.stringify(
                            (tc.result as { data?: unknown } | undefined)?.data,
                          ).slice(0, 300)}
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
                          provisioned ✓{' '}
                          {JSON.stringify(
                            (tc.result as { data?: unknown } | undefined)?.data,
                          ).slice(0, 300)}
                        </div>
                      )}
                      {needsProvisionConfirm && confirmation === 'rejected' && (
                        <div class="chat-toolcall-status">
                          rejected by user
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