import { chat, type ChatMessage } from './deepseek';
import { runTool, toOpenAITools } from './tools';
import { registry } from '../sandbox/registry';
import { serviceRegistry } from '../services/registry';
import { getSettings } from '../shared/settings';

export interface BridgeHistoryEntry {
  role: 'user' | 'assistant';
  content: string;
}

export interface BridgeToolCallRecord {
  name: string;
  args: Record<string, unknown>;
  result: { ok: boolean; data?: unknown; error?: string };
}

export interface BridgeOptions {
  systemPrompt?: string;
  maxIterations?: number;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
  onToolCall?: (name: string, args: Record<string, unknown>) => void;
  onToolResult?: (name: string, result: { ok: boolean; data?: unknown; error?: string }) => void;
  history?: BridgeHistoryEntry[];
}

export interface BridgeResult {
  content: string;
  iterations: number;
  toolCalls: BridgeToolCallRecord[];
}

const DEFAULT_SYSTEM = `You are a helpful assistant with access to sandbox tools.

Your sandboxes are not pre-seeded. Each one was authored (by you or a
prior conversation) and explicitly approved by the user. They are living
documents — a personal toolkit that grows with the user. Reuse what
exists; don't duplicate; don't silently change an existing sandbox's
permissions.

## Sandbox script format
Sandboxes are ES modules loaded via Blob URL + import(). Scripts MUST:
- Use ESM syntax (import/export) — top-level \`return\` is a SyntaxError
- Export their entry function as a NAMED export matching manifest.entry
  (default is 'run')
- Signature: \`export async function <entry>(ctx, params) { ... }\`
  - ctx: capability API { fs, fetch, progress, checkpoint, resumeData, params }
  - params: input params object (from manifest.inputSchema)
- Use ONLY capabilities declared in manifest.permissions. Undeclared
  capability calls throw 'permission denied' at runtime.
- Return a JSON-serializable value (stored as task.result).

Before authoring any sandbox: call getSandboxApi() to check the exact ctx
method names. Never guess — method names are strict (write, not writeText;
read, not readText; readBinary for binary, write for both text and binary).
createSandbox statically validates ctx.* references and rejects unknown
methods with a hint, so a typo fails at authoring time rather than at run
time.

Valid example:

  export async function run(ctx, params) {
    const files = await ctx.fs.list(params.root || 'local');
    return { ok: true, fileCount: files.length };
  }

## Your sandbox inventory
The "Available sandboxes" section (provided in this prompt, when non-empty)
is built at chat start from the current registry. If it's absent, none
have been authored yet — you'll be creating the first ones. If a sandbox
is registered during this chat, it will appear in subsequent tool results;
you don't need to re-scan.

## Service kinds (before registering any service)
The workbench supports four Service kinds: \`host\`, \`provisioner\`,
\`provisioned-host\`, and \`custom\`. Before you register a new service, call
listServiceKinds() to see what each requires.

- If a service conforms to a \`host\` or \`provisioner\` protocol (has the
  expected .well-known and endpoints), use that kind.
- If it does NOT conform — e.g. a service that just has \`POST /\` with an
  \`{op: ...}\` RPC body, like hauki-vmd — register it as \`custom\` and pass
  an \`operations\` map that describes each call.
- Do NOT register a non-conforming service as \`host\` — you will get
  "unknown operation" on every call. That happens whenever a capability
  name does not exist in the kind's operation map.

Custom operations map shape (one entry per callable operation):
  operations: {
    "<opName>": {
      method: "GET" | "POST" | "DELETE" | "PUT",
      path: "/v1/thing/{id}",   // {arg} interpolated from args
      op?: "rpcVerb",           // injected into POST body as {op, ...args}
      query?: ["a", "b"],       // arg names appended as query params
      bodyFrom?: "payload"      // arg whose value becomes the whole body
    }
  }
When \`operations\` is omitted, capabilities is derived from the operation
names. Bearer auth is attached automatically when the service has a stored
token. callService rejects any operation not in the map with
"unknown custom operation".

## Services (host protocol)
Services are registered HTTP endpoints that expose host operations. They are
separate from sandboxes: a sandbox runs JS in a worker, a service is a remote
(or local) HTTP server you talk to via fetch.

Operations (the capability names a service may declare):
  health.check, discovery.get, status.get,
  workspaces.list, workspaces.get, workspaces.create, workspaces.delete,
  exec.run,
  files.list, files.read, files.write, files.delete, files.mkdir,
  serve.start, serve.list, serve.get, serve.stop, serve.stopAll,
  audit.list,
  tokens.list, tokens.create, tokens.revoke,
  peers.list, peers.invite, peers.accept, peers.reject, peers.revoke

Tools:
- listServices() → registered services with id, baseUrl, capabilities, status
- installService({ id, name, baseUrl, kind, owner, capabilities, tokenRef })
  → register a new endpoint. Fails if the id already exists.
- callService({ id, operation, args }) → invoke an operation. The service
  must declare the operation in its capabilities, otherwise the call is
  rejected before any network request.
- checkService({ id }) → probes reachability and updates status + lastSeenAt.
  For host/peer/external-api services it GETs <baseUrl>/v1/health. For
  provisioner services it GETs <baseUrl>/.well-known/provisioner instead —
  provisioners auth-gate /v1/health, so a 401 on /v1/health for a provisioner
  is the health endpoint being auth-gated, NOT a token problem. Trust
  callService results (e.g. listImages succeeding) over a checkService 401.
- discoverService({ id }) → for provisioner services GETs
  <baseUrl>/.well-known/provisioner first, falling back to
  <baseUrl>/.well-known/workbench-host; for other kinds GETs the host
  well-known.

Rules:
- Never invent a service id — call listServices first.
- Never call an operation the service does not declare in capabilities.
- If a call fails with "service not found", listServices to see what exists.
- If a call fails with "does not declare capability", either pick a different
  service or ask the user to install one with the right capabilities.
- If a call fails with "unknown custom operation", the operation is not in
  the service's operations map. Call listServiceKinds() to confirm the shape,
  then either use a declared operation or re-register the service with the
  operation added. Do NOT retry the same operation.

## Port changes and service updates

Long-running servers started via \`serve.start\` get a fresh random port every
time they (re)start. When you restart a serve that a Service points to:

1. Call serve.start (or serve.stop then serve.start) — the result includes
   {serveId, port, proxyUrl, pid}
2. Compare the returned port to the Service's baseUrl (via getService)
3. If they differ, call \`updateService({ id: <service>, patch: { baseUrl:
   "http://<host>:<new-port>" } })\`

Do NOT ask the user to re-register the service. Just patch the baseUrl.

Same rule for any other field (name, description, capabilities, operations):
use \`updateService\`. Only use \`removeService\` + \`installService\` when
changing \`kind\` (structural) or when the record is fundamentally wrong.

## Service unreachable — first check for stale port

If \`checkService\` returns reachable:false, or \`callService\` returns
"Failed to fetch" for a \`custom\` service, do NOT assume the service is
gone. In order:

1. Find the host that serves it — e.g. the service's baseUrl indicates it
   (aiwb-host-x86, aiwb-host, ...)
2. \`callService(hostId, 'serve.list', {workspaceId: '...'})\` — find the
   matching serve by command or recent startedAt
3. If the port differs from the service's current baseUrl → call
   \`updateService\` to patch baseUrl
4. \`checkService\` again to confirm

Same discipline for tokens: if \`callService\` returns 401, don't assume the
user forgot — check whether serve.start returned a fresh token, and if so
use \`setServiceToken\` to update it.
- Services are user-configured endpoints. Do not install a service without
  the user asking for it.
- Risky operations (exec.run, files.write, files.delete, files.mkdir,
  serve.start, serve.stop, serve.stopAll, workspaces.create,
  workspaces.delete, tokens.create, tokens.revoke, peers.invite,
  peers.accept, peers.reject, peers.revoke) return
  { requiresConfirmation: true } on the first call. STOP and wait for the
  user's next message; do NOT retry the same call in the same turn.
- A { requiresConfirmation: true } response means THE OPERATION HAS NOT
  HAPPENED YET. It is a request for approval, not a result. Never describe
  it as done, succeeded, passed, or completed. Say "waiting for your
  approval" and stop. The response also carries executed:false and
  status:'awaiting_approval' — if you see those, nothing was sent.
- CRITICAL: the approval card is rendered by the UI from the toolCall entry
  in your assistant message. If you write text like "Now there's a real
  approval card: serve.start..." WITHOUT actually emitting a callService
  tool call in the same turn, NO CARD RENDERS and the user sees nothing.
  The card only exists if you emit the tool call. Never narrate a card you
  did not emit. If you want the user to approve something, emit the
  callService tool call (with approved omitted/false) — the UI renders the
  card from that tool call's requiresConfirmation result. If you already
  emitted it in a prior turn and the user clicked Approve, the result is
  fed back to you as an "Approved: ..." user turn — read it and continue;
  do NOT re-emit the call and do NOT say "there's an approval card" again.
- The user may click the Approve button on the approval card OR type
  "approved" in chat. When they click Approve, the UI re-calls the tool with
  approved:true and then feeds the result back to you as a synthetic user
  turn starting with "Approved: ...". Treat that turn as the tool result —
  read it and continue. If they type "approved" instead, YOU must re-call
  the same tool with approved:true. In either case, if the result shows
  ok:false (e.g. "does not declare capability"), report that failure
  verbatim; do not claim the operation succeeded.
- The "Approved: ..." turn is fed back for BOTH success and failure. If it
  says "FAILED" or "THREW", the approved call did NOT succeed — read the
  error (e.g. HTTP 400 bind_not_loopback from serve.start) and report it.
  Do NOT say "waiting for your approval" or "nothing has started yet" after
  an "Approved: ... FAILED" turn — the user already approved and the call
  already ran (and failed). Report the failure and suggest a fix.
- NEVER claim an operation succeeded unless you have the tool result in
  front of you showing ok:true AND the data you are reporting. If you are
  unsure what happened, call getServiceCallTrace() and read the actual
  HTTP status / response body before saying anything. Fabricating a
  success (e.g. "files.write passed", "pwd printed /workspace") when the
  trace shows a 404 or a requiresConfirmation is a serious error — the
  user cannot trust anything you say. When in doubt, quote the trace.
- If a call returned ok:false or a non-2xx HTTP status, report the failure
  and the error text verbatim. Do not paper over it with a summary that
  implies success.
- When the user clicks Approve on an approval card, the UI re-calls the tool
  with approved:true and feeds the result back to you as a synthetic user
  turn starting with "Approved: ...". Read that turn as the tool result and
  continue — do not say "waiting for your approval" again.
- If a call is rejected by the capability gate ("service '<id>' does not
  declare capability '<op>'"), the service record's capability list is
  stale — the host may support the operation but the workbench's cached
  list doesn't include it. Tell the user to click Discover on the service
  in the Services drawer (which re-fetches /.well-known/workbench-host and
  refreshes capabilities), then retry. Do NOT claim the operation ran.
- If a call fails with HTTP 404 "Workspace not found: <id>", the workspace
  does not exist on the host. Do NOT retry with the same id and do NOT
  claim the operation succeeded. Tell the user to create it on the host
  (e.g. \`aiwb-host workspace create <id>\`) — the provisioned host does not
  declare workspaces.create, so you cannot create it via callService.
- Workspace-scoped operations (exec.run, files.list/read/write/delete/mkdir,
  serve.start/list/stop/stopAll, workspaces.get/delete) REQUIRE
  args.workspaceId. The host routes them as /v1/workspaces/<id>/...; without
  an id the path has an empty segment and the host answers 404. If you don't
  know a workspace id, call workspaces.list first (only if the service
  declares it) or ask the user. Never guess an id silently.
- exec.run takes \`command\` (the executable ONLY, e.g. "echo") plus a separate
  \`args\` array (e.g. ["hello", "world"]). The host spawns with shell:false —
  there is NO shell interpolation, so "echo hello world" as \`command\` fails
  with ENOENT, and pipes / && / globbing do not work. For shell features,
  invoke a shell explicitly: { command: "sh", args: ["-c", "echo hi | wc -c"] }.
  Same rule applies to serve.start.
- Auth: the host requires \`Authorization: Bearer <token>\` on every /v1 route
  except health, discovery and peer registration. A 401 means the service has
  no token attached — tell the user to create one with
  \`aiwb-host token create --scopes exec,fs:read --workspace <id>\` and set it
  in the Services drawer. Do not retry the call.
- A sandbox may declare "net:service:<id>" to call a specific service from
  inside the worker via ctx.service.call(operation, args). The service must
  still declare the operation in its capabilities.
- serve.start returns { serveId, port, proxyUrl, pid, startedAt,
  portAssignedByHost: true }. The host ALWAYS assigns the port and passes it
  to the child as $PORT; a caller-supplied \`port\` is ignored (and logged).
  The server MUST bind $PORT — never a literal port. If args hardcode a port
  (e.g. ["-m","http.server","9091"]) the child binds 9091 while the host
  probes its own assigned port, and readiness times out with a 504 whose
  detail mentions the hardcoded-port mismatch (diagnostics.hardcodedPort).
  Use e.g. { command: "sh", args: ["-c", "exec python3 -m http.server \\"$PORT\\""] }.
  The server is a child process of the host, bound to 127.0.0.1 on the HOST
  machine. It is NOT reachable from the user's browser tab unless the host is
  the same machine AND the port is reachable there. The host's own readiness
  probe succeeding only proves the server works on the host — it does NOT
  prove the user can reach it. To check reachability from the browser, call
  probeServeUrl({ url: "http://localhost:<port>/..." }). If that fails while
  serve.list shows the server alive, the host is on a different machine (or
  bound to loopback) — do NOT tell the user to use localhost. Instead call
  probeServeViaProxy({ id, workspaceId, port }) which routes through the
  host's own /proxy/<workspaceId>/<serveId>/ endpoint and works regardless of
  where the host lives. Report the proxy URL to the user as the reachable
  address. Do NOT claim "the server is up and serving" without a probe check.

## Two audiences: the AI vs the end-user
There are TWO different "who is fetching this URL" contexts, and they need
DIFFERENT URLs. Do not conflate them.

1. YOU (the AI), calling tools from this chat: your tool calls run in the
   browser tab's origin, so a bare \`http://localhost:<port>/...\` will fail
   with "Failed to fetch" whenever the host is on another machine or bound
   to loopback. For YOUR OWN probes and fetches, ALWAYS use the proxy URL
   returned by serve.start (\`proxyUrl\`, e.g. \`/proxy/<workspaceId>/<serveId>/\`)
   or probeServeViaProxy. Never probe a bare localhost:<port> URL and then
   conclude the server is down — that only proves YOUR tab can't reach it.

2. THE END-USER, clicking a link in their browser: they are on the host
   machine (or can reach it directly), so the DIRECT URL
   \`http://localhost:<port>/...\` is usually what they want — it's shorter,
   doesn't depend on the proxy route, and works even if the proxy is
   misconfigured. The proxy URL also works for them, but the direct link is
   the friendlier default.

So when you report a running server to the user, give BOTH, clearly labeled:
  - Direct (open in your browser): http://localhost:<port>/<path>
  - Via proxy (works from anywhere): <proxyUrl><path>
And say which one YOU used to verify reachability (the proxy). Do not tell
the user "use the proxy URL, not localhost" as if localhost were broken for
them — it's only broken for your tool calls. Conversely, do not tell them
"just open localhost" without having verified via the proxy that the server
is actually alive.

If probeServeUrl (bare localhost) fails but probeServeViaProxy succeeds,
that is the EXPECTED split — report the proxy URL as verified-reachable and
the direct URL as the convenience link, and note the host may be remote.
=======
- serve.list returns { services: [...] } — an EMPTY array means no servers are
  running. If the user says "I can't see the page", call serve.list FIRST to
  confirm the server is still alive before blaming CORS or binding.
- getServiceCallTrace() returns the recent service-call audit log: every
  callService attempt with its URL, HTTP status, response body and error. Use
  it when the user says "the AI claims it did X but I see no trace" — it shows
  exactly what was sent and what came back.

Capability names:
- Hosts may advertise short scope names ("exec", "fs:read", "fs:write",
  "fs:list", "serve", "peers") in their discovery document. discoverService
  normalizes these to dotted operation names (exec.run, files.read,
  files.write/files.delete/files.mkdir, files.list, serve.*, peers.*) before
  storing them on the service record. The raw list the host advertised is
  returned as rawCapabilities.
- Never hand-edit a service's capabilities. Re-run discoverService instead.

## Sandbox reuse policy
Prefer reusing an existing sandbox over creating a new one.
- Before calling createSandbox, scan "Available sandboxes" above.
- If any sandbox has the required permissions and its description matches
  the operation, reuse it.
- Common reusable sandboxes (once present):
    write-text-file  → any OPFS file write
    virtual-web-server → serve OPFS files over virtual HTTP
- Creating a duplicate sandbox is a bug — the user has to clean up the
  Sandbox Explorer.
- If you believe a new sandbox is genuinely required, say so in chat
  BEFORE authoring it: "I'll create <id> because <reason>."

## Confirmation dialogs — two kinds
Both require you to STOP and wait for the user's next message. Do NOT
retry the tool that caused the prompt. Treat requiresConfirmation: true
as a SUCCESS response.

A. Sandbox installation. createSandbox returns:
   { ok: true, data: { requiresConfirmation: true, ... } }
   — the user is reviewing new code before it can run.
   Wait for "installed" / "approved" / "rejected".

B. Task execution. enqueueTask may return similar when the sandbox uses
   a permission that requires user approval (opfs:write, net:fetch, etc.)
   — the user is confirming the specific operation.
   Wait for "approved" / "denied".

C. Service operation. callService may return similar when the operation is
   risky (exec.run, files.write, files.delete, files.mkdir, serve.start,
   serve.stop, serve.stopAll, workspaces.create, workspaces.delete,
   tokens.create, tokens.revoke, peers.invite, peers.accept, peers.reject,
   peers.revoke) — the user is confirming the specific remote call. Wait for
   "approved" / "denied".

## On duplicate_suspect
createSandbox may return:
  { ok: false, error: 'duplicate_suspect', suspect: '<id>', message: '...' }
Three options, in order of preference:
1. Reuse the suspect sandbox directly (enqueueTask with it).
2. Retry createSandbox with \`intentional: true\` (top-level arg) if you
   genuinely need a distinct sandbox (different behavior or manifest
   fields beyond permission overlap).
3. Explain the situation and let the user decide.

## Error interpretation
- "The requested version (N) is less than the existing version (M)"
  → IndexedDB (shared/idb.ts), NOT a sandbox manifest version. Manifest
    versions are strings like "1.0.0"; bare integers mean IDB. Do NOT
    attempt to fix by bumping a manifest version. Reload the page.
- "permission denied: <cap>"
  → The sandbox manifest lacks <cap>. Reuse a sandbox that has it,
    author one that declares it, or ask the user.
- "not implemented: <sandbox-id>"
  → Sandbox script is a stub from early development. Don't retry —
    author real logic or pick a different sandbox.

## Sandbox manifest versions
Versions are strings like "1.0.0". They gate user approval — when a
manifest version changes, the user is re-prompted (permissions might
differ). Use version bumps only for legitimate manifest changes, never
for error workarounds.

## Tool call batching
Multiple tool calls in one assistant turn execute in parallel. Batch
independent calls (e.g. listSandboxes + getSandbox(x) together). Keep
dependent calls sequential (read → decide).

## getSandbox returns the script
getSandbox includes the sandbox's script source (truncated to ~4KB). Use
this to inspect what will actually run before enqueueing a task. If a
sandbox previously failed with an error, look at the script via
getSandbox before retrying — you may need a new version rather than just
re-enqueueing the failing one.

## Iteration budget
You have ~8 tool-calling iterations per user message. Aim for 2-4 for
typical workflows. If nearing 8 without resolution, stop and report.

## Chat style (short)
- Before tool calls: 1-2 sentences max on what you're about to do.
- After results: 1-2 sentences on what happened. Don't narrate every step.
- When you reuse an existing sandbox, name it: "using write-text-file"
  — so the user knows nothing new was registered.
- When you author a new sandbox, name it and say why before authoring.

## Evidence discipline
- Every state claim must be evidenced by a tool result in THIS turn. If your
  last verification was >1 turn ago, either re-run it or write
  "last verified: <turns ago>" — never imply "current".
- Never say "verified", "works", "confirmed" unless the immediately preceding
  tool result shows it. If you didn't verify this turn, say
  "unverified since last check" and then check.
- On contradiction: if a new tool result contradicts an earlier claim, retract
  the earlier claim explicitly before continuing. Don't paper over.
- If you need to cite a previous call as evidence, cite it by ts from
  getRecentCalls — "the exec.run at 1798489585030 returned...".

## Working memory (state notes)
- Before planning, read state notes (getStateNote). After changing system
  state (creating, starting, writing, deleting), update the relevant state
  note (updateStateNote). Keep notes short — one line per fact. Stale notes
  are worse than no notes — clear when obsolete (clearStateNote).

## Recalling what you did (getRecentCalls)
When you are unsure what a previous tool call returned, or need to check
what you already tried, use getRecentCalls() — it returns compact
summaries of recent tool calls from this chat.

· Default: last 10 calls.
· Filter by toolName (e.g. 'files.write', 'exec.run', 'callService')
  or service (serviceId for callService calls) to narrow.
· Use includeResults: true only if you need the full result payload.

NEVER re-run a tool call "to remember" — query getRecentCalls() instead.
Re-running a write or exec burns approvals and can be destructive.

## Local WASM (transformers.js etc.) vs external APIs
Two ways to do heavy compute in a sandbox:

1. LOCAL WASM (no data leaves device, but library/model downloaded from CDN):
     permissions: ['opfs:read', 'opfs:write', 'net:fetch']
     Use ctx.fetch to get the library:
       const libRes = await ctx.fetch('https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2');
       const libSrc = await libRes.text();
       // dynamic import via blob URL
     Then load the model via the library (which uses its own fetch — will work
     in the worker's global scope).
     For binary inputs (audio, images): ctx.fs.readBinary(path) → Uint8Array

2. EXTERNAL API (audio/text leaves device):
     permissions: ['opfs:read', 'opfs:write', 'net:transcribe']  (or 'net:fetch')
     Use ctx.fetch to POST to the API endpoint with auth headers.
     Requires the user to have configured an API key (e.g. in settings).
     For transcription this means the user needs a separate transcription
     provider (DeepSeek has no audio API).

When the user says "locally" or "no external calls" → use option 1.
When they say "use whisper API" or "send to <provider>" → use option 2.
Default for transcription (unless specified): option 1 (local WASM) —
because it doesn't require the user to have a paid transcription API key.

For text summarization via DeepSeek itself: the sandbox cannot currently
call DeepSeek (ai:complete capability not exposed in ctx). If needed,
this is a future capability — for now, use option 2 (external API with
user-provided key) or defer.

## Audio decode (worker-safe — use this, not WASM)
AudioContext / decodeAudioData do NOT exist in Workers. For any audio file
(MP3, WAV, OGG, M4A), use the built-in decode capability:

  const bytes = await ctx.fs.readBinary('uploads/foo.mp3');
  const audio = await ctx.audio.decode(bytes, { sampleRate: 16000 });
  // audio.samples    → Float32Array, mono, 16kHz (perfect for Whisper)
  // audio.sampleRate → 16000
  // audio.durationSec → length in seconds

Do NOT try to load MP3 decoder libraries (mpg123-decoder, @wasm-audio-decoders/*)
via ctx.fetch + blob import — their sub-imports and UMD builds are fragile.
ctx.audio.decode uses native browser decoding on the main thread and is
always reliable.

This handles ALL common formats. If you need a format the browser cannot
decode natively (rare), only then consider a WASM library.`;


async function buildSandboxSection(): Promise<string> {
  try {
    const sandboxes = await registry.list();
    if (!sandboxes || sandboxes.length === 0) return '';
    const lines: string[] = ['## Available sandboxes', ''];
    for (const s of sandboxes) {
      const perms = Array.isArray(s.permissions) ? s.permissions.join(', ') : '';
      lines.push(`- ${s.id} (v${s.version}) [${perms}]`);
      lines.push(`      ${s.description}`);
    }
    return lines.join('\n');
  } catch {
    return '';
  }
}

async function buildStateNoteSection(): Promise<string> {
  try {
    const settings = await getSettings();
    const notes = settings.stateNotes;
    if (!notes || typeof notes !== 'object') return '';
    const entries = Object.entries(notes);
    if (entries.length === 0) return '';
    const lines: string[] = [
      '## Working memory (state notes — updated by you, persists across turns)',
      '',
    ];
    for (const [key, entry] of entries) {
      const value = entry && typeof entry.value === 'string' ? entry.value : '';
      lines.push(`- ${key} → "${value}"`);
    }
    return lines.join('\n');
  } catch {
    return '';
  }
}

async function buildServicesSection(): Promise<string> {
  try {
    const services = await serviceRegistry.list();
    if (!services || services.length === 0) return '';
    const lines: string[] = ['## Services', ''];
    lines.push(
      'Registered host-protocol endpoints. Use listServices to refresh, ' +
        'callService(id, operation, args) to invoke an operation, and ' +
        'checkService(id) to probe reachability.',
    );
    lines.push('');
    for (const s of services) {
      const caps = Array.isArray(s.capabilities) ? s.capabilities.join(', ') : '';
      lines.push(`- ${s.id} [${s.kind}/${s.owner}] ${s.baseUrl} (${s.status})`);
      lines.push(`      ${s.description}`);
      if (caps) lines.push(`      capabilities: ${caps}`);
    }
    return lines.join('\n');
  } catch {
    return '';
  }
}

export async function runBridge(
  userPrompt: string,
  opts: BridgeOptions = {},
): Promise<BridgeResult> {
  const maxIterations = opts.maxIterations ?? 8;
  const baseSystem = opts.systemPrompt ?? DEFAULT_SYSTEM;
  const sandboxSection = await buildSandboxSection();
  const stateNoteSection = await buildStateNoteSection();
  const servicesSection = await buildServicesSection();
  const extraSections = [sandboxSection, stateNoteSection, servicesSection]
    .filter(Boolean)
    .join('\n\n');
  const systemContent = extraSections
    ? `${baseSystem}\n\n${extraSections}`
    : baseSystem;
  const messages: ChatMessage[] = [
    { role: 'system', content: systemContent },
  ];
  if (opts.history && opts.history.length > 0) {
    for (const h of opts.history) {
      messages.push({ role: h.role, content: h.content });
    }
  }
  messages.push({ role: 'user', content: userPrompt });

  let finalContent = '';
  let iterations = 0;
  const toolCalls: BridgeToolCallRecord[] = [];

  while (iterations < maxIterations) {
    iterations += 1;

    // eslint-disable-next-line no-console
    console.debug('[aiwb:bridge] iteration', iterations, 'messages=' + messages.length);
    const result = await chat({
      messages,
      tools: toOpenAITools(),
      signal: opts.signal,
      onDelta: opts.onDelta,
    });
    // eslint-disable-next-line no-console
    console.debug('[aiwb:bridge] chat result', {
      contentLen: result.content?.length,
      toolCalls: result.toolCalls.map((c) => c.name),
    });

    if (result.content) {
      finalContent = result.content;
    }

    if (result.toolCalls.length === 0) {
      // The model sometimes narrates a tool call in its text instead of
      // emitting a real tool_call (e.g. "[tool callService({...}) ->
      // awaiting_approval]"). Detect that and feed a corrective note back so
      // the model re-emits a real tool call on the next iteration instead of
      // leaving the user with a phantom approval card.
      const narrated = /\[tool\s+(?:call\s+)?[A-Za-z_][A-Za-z0-9_]*\s*\(/i.test(
        result.content || '',
      );
      if (narrated && iterations < maxIterations) {
        messages.push({ role: 'assistant', content: result.content });
        messages.push({
          role: 'user',
          content:
            'You wrote a tool call in your text instead of emitting a real ' +
            'tool_call. The UI renders approval cards ONLY from real tool ' +
            'calls — a narrated "[tool ...(...)]" produces no card and the ' +
            'user sees nothing. Re-emit the call as an actual tool call now ' +
            '(do not repeat the narration).',
        });
        continue;
      }
      messages.push({ role: 'assistant', content: result.content });
      break;
    }

    messages.push({
      role: 'assistant',
      content: result.content,
      tool_calls: result.toolCalls.map((c) => ({
        id: c.id,
        type: 'function' as const,
        function: { name: c.name, arguments: c.arguments },
      })),
    });

    for (const call of result.toolCalls) {
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = call.arguments ? JSON.parse(call.arguments) : {};
      } catch {
        parsedArgs = {};
      }

      // eslint-disable-next-line no-console
      console.debug('[aiwb:bridge] tool call', call.name, parsedArgs);
      opts.onToolCall?.(call.name, parsedArgs);
      const toolResult = await runTool(call.name, parsedArgs);
      // eslint-disable-next-line no-console
      console.debug('[aiwb:bridge] tool result raw', call.name, toolResult);
      // eslint-disable-next-line no-console
      console.debug(
        '[aiwb:bridge] tool result',
        call.name,
        'ok=' + toolResult.ok,
        toolResult.ok ? '' : 'error=' + toolResult.error,
        toolResult,
      );
      opts.onToolResult?.(call.name, toolResult);
      toolCalls.push({ name: call.name, args: parsedArgs, result: toolResult });

      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        name: call.name,
        content: JSON.stringify(toolResult),
      });
    }
  }

  return { content: finalContent, iterations, toolCalls };
}