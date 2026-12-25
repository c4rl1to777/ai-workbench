# AIWB {aiwb-0001}
> description: Local-first, AI-assisted workbench SPA — chat-driven OPFS, sandbox registry, and durable task queue backed by a Service Worker + dedicated Executor Worker.
> type: project
> status: bootstrapping
> tags: [pwa, opfs, sandbox, deepseek, worker, service-worker, ai, local-first]
> format: ast-md/v2
> work_root: /mnt/mesh_shared/HAUKI/ai-workbench
> alt_work_root_win: %LOCALAPPDATA%\aiwb
> base_dir_unix: /var/lib/aiwb
> base_dir_win: %LOCALAPPDATA%\aiwb
> default_port: 5173
> bot_contract: |
  This AST-MD is machine-consumable by hauki.
  Contract:
    1. Find # AIWB {aiwb-0001}; read work_root.
    2. Read state-global-0001: current_phase, ai_focus, iteration_goal,
       iteration_instructions, context_files[].
    3. For each file-node id in context_files[], read its `path` prop,
       resolve against work_root, and load contents per `include` prop.
    4. Build a DeepSeek brief (system prompt + scope files + iteration goal).
    5. Parse response for fenced blocks: patch: / file: / ast-md: / instruction:.
    6. Dry-run → human review → apply.
    7. `ast-md` blocks UPDATE or INSERT nodes back into this file. Next free id: aiwb-file-0078
    8. Update last_build_id / last_build_status in state-global-0001.
  Round-trip check: `hauki round-trip aiwb.plan.ast.md` must be a no-op.

## GOAL {aiwb-goal-0001}
> description: Why this project exists and what "shipped" looks like.
> type: goal
> problem: |
  Users with local folders of unstructured content (sales call recordings,
  notes, CSVs, PDFs) must either upload everything to cloud services
  (privacy loss) or chain together CLI tools (friction, no AI help).
  Non-technical users have no path; technical users burn hours on glue.
  There is no "chat drives my local filesystem safely, in the browser,
  with durable background work" experience.
> solution: |
  A browser SPA where the user chats with DeepSeek. The AI discovers the
  local environment (OPFS VFS, mounted folders, sandbox registry) via a
  typed tool interface, authors missing capabilities as isolated sandbox
  workers, registers them, and enqueues durable tasks against real files.
  A minimal Task Manager and File Explorer give the user visibility without
  forcing them into an IDE. Everything that touches file bytes stays on
  the device; only tool-call metadata and prompts reach the API.
> privacy: |
  File contents never leave the device unless the user explicitly enables
  a `net:*` capability on a specific sandbox AND confirms the endpoint.
  DeepSeek sees: chat text, tool names, tool results that are pure
  metadata (paths, sizes, hashes, task status), and any file previews the
  user explicitly asks for. OPFS contents are inaccessible to the network
  by default.
> success_criteria: |
  - A new user pastes a DeepSeek API key and, in under 2 minutes, asks
    "summarize every .md in ~/Notes", watches the AI author or reuse a
    sandbox, mount the folder, and run a task to completion.
  - Closing the tab and reopening preserves the task queue, mounts, and
    sandbox registry; running tasks either resume or are recoverable.
  - A named sandbox script authored by the AI in one session is reused
    without re-authoring in the next.
  - All file bytes remain on-device; a network inspector shows only API
    calls to the DeepSeek endpoint (and user-approved `net:*` endpoints).
> non_goals: |
  - Not a full IDE or code editor; scripts are tiny and AI-authored.
  - Not a replacement for backend pipelines or cloud compute in v1.
  - Not multi-user, not multi-tenant, no accounts in v1.
  - No vector search / RAG over OPFS in v1 (v2 candidate).

## ROADMAP {aiwb-roadmap-0001}
> description: Curated "now / next / later" view. NOW is the source of truth.
> type: roadmap
> updated_at: 2026-12-20

### NOW {aiwb-window-now}
> description: Phase 0 foundations — a runnable skeleton with stable boundaries.
> type: sprint-window
> status: active
> goal: |
  A Vite + TS app boots, registers a Service Worker, loads an Executor
  Worker via Comlink, and round-trips a typed ping through BroadcastChannel.
  Shared type contracts, IDB schema, and the sandbox manifest schema exist.
  No features yet — only the skeleton and its contracts.
> tasks: [aiwb-task-0001, aiwb-task-0002, aiwb-task-0003, aiwb-task-0004, aiwb-task-0005]
> unblocks: [aiwb-phase-0001]
> owner: human+ai

### NEXT {aiwb-window-next}
> description: Phase 1 + 2 — real files in OPFS + local mount + sandbox registry.
> type: sprint-window
> status: queued
> tasks: ""
> unblocks: [aiwb-phase-0003]
> guardrail: |
  Phase 0 acceptance tests must pass. No sandbox execution yet — registry is
  data only. Manifest schema is validated and permission enum is frozen.
> owner: ai

### LATER {aiwb-window-later}
> description: Phases 3–6 — task runtime, AI bridge, Task Manager UI, v1 release.
> type: sprint-window
> status: backlog
> tasks: ""
> guardrail: |
  Only begin once Phase 1 (OPFS) and Phase 2 (registry) are done. AI bridge
  must not be built against un-validated tool contracts.
> owner: ai

### V2_ROADMAP {aiwb-window-v2}
> description: Remote services and remote sandboxes — Phase 7.
> type: sprint-window
> status: backlog
> guardrail: |
  v1.0 must ship first. SandboxProvider abstraction in Phase 7 depends on
  the local provider being a clean concrete implementation of the interface.
> owner: ai

## STATE {aiwb-state-0001}
> description: Iteration focus. hauki reads this node every run.
> type: state

### GLOBAL {state-global-0001}
> current_phase: aiwb-phase-0007
> ai_focus: "Service registry round 5: Match services to work with aiwb-host service at port 7777"
> iteration_goal: "Add a Service registry:"
> iteration_instructions: |
  Can you help trouble shoot and either fix or add debug/audit loggng to see clearly what happens, since the AI via app chat claims to have opened ports that I don't see any traces or signs of anywhere, nor can I access them:
  
  ==
  can you use the local host service at localhost:7777 and test with a hello world echo type run?
  Here's where things stand:
  
  **What worked**
  - `checkService` ? `local-7777` is reachable (HTTP 200, 23ms).
  - `discoverService` ? host `DESKTOP-RHOP8UF`, protocol v1, advertises `exec.run`, `files.*`, `serve.*`, `peers.*`.
  
  **What's pending**
  - `exec.run` is a risky operation, so it returned `requiresConfirmation: true` and **has not run yet**. I'm waiting on your approval.
  
  **One caveat:** the service does **not** declare `workspaces.list`, so I couldn't look up a real workspace id. I guessed `"default"` for the echo test  if that workspace doesn't exist on the host, the call will 404 and you'll need to tell me the correct id.
  
  So: **approve the `exec.run` call** (`workspaceId: "default"`, `command: "echo hello world"`) and I'll re-issue it with `approved: true` to get your hello world back.
  The workspace id is: smoke
  Approved
  Hello world works. ?
  
  **Result**
  ```
  stdout: "hello world\n"
  stderr: ""
  exitCode: 0
  durationMs: 98
  ```
  
  **What the test taught us about `local-7777`'s `exec.run`:**
  - Requires `workspaceId`  `smoke` is valid.
  - `command` is the **executable only**, not a shell string. `"echo hello world"` ? `spawn echo hello world ENOENT`.
  - Arguments go in a separate `args` array: `{ command: "echo", args: ["hello", "world"] }`.
  - No shell interpolation  so no pipes, `&&`, or globbing unless you invoke a shell explicitly (e.g. `command: "sh", args: ["-c", "..."]`).
  
  The host service is healthy and usable for exec. Want me to try anything else  a shell one-liner, `files.list` on `smoke`, or `serve.start`?
  what is serve.start for? starting server processes?
  Yes  `serve.start` starts a long-lived HTTP server process inside a workspace, serving files from that workspace's directory.
  
  **What it does**
  - Spawns an HTTP file server rooted at the workspace path (like `python -m http.server`), listening on a port.
  - Returns a handle/URL you can hit from the browser or `ctx.fetch`.
  
  **The `serve.*` family**
  - `serve.start`  launch a server (risky ? needs approval). Takes `workspaceId`, plus `command`/`args` for the server executable and a port/bind option.
  - `serve.list`  show running servers (ids, ports, roots, status).
  - `serve.stop`  kill one server by id.
  - `serve.stopAll`  kill all of them.
  
  **Why it's separate from `exec.run`**
  `exec.run` is one-shot: spawn, run to completion, collect stdout, exit. A server never exits, so it needs its own lifecycle  start returns immediately with a handle, and you manage it via `list`/`stop`. That's also why `serve.start` is gated behind confirmation: it opens a listening socket and keeps a process alive.
  
  **Typical flow**
  1. `files.write` a file into `smoke`.
  2. `serve.start` on `smoke` (approve).
  3. Fetch the URL to verify it's serving.
  4. `serve.stop` when done  don't leave orphaned listeners.
  
  Want me to run that round-trip on the `smoke` workspace?
  great, let's test it please
  Pending your approval on the `files.write`:
  
  - **Service:** `local-7777`
  - **Operation:** `files.write`
  - **Args:** `workspaceId: "smoke"`, `path: "hello.txt"`, `content: "hello from serve.start test\n"`
  
  This creates the file the server will serve. Approve and I'll continue to `serve.start` (which will need its own approval), then fetch the URL and `serve.stop` to clean up.
  Approved
  I need to start the server now  `serve.start` is a separate risky operation and needs its own approval.
  
  **Pending confirmation:**
  - **Service:** `local-7777`
  - **Operation:** `serve.start`
  - **Args:** `workspaceId: "smoke"` (serving the workspace root, so `hello.txt` should be reachable)
  
  Approve and I'll start it, fetch the URL to verify `hello.txt` comes back, then `serve.stop` to clean up.
  Approved
  Server is up and serving. ?
  
  **Result**
  - `serve.start` ? server id `srv-1`, listening on `http://localhost:8080`, root = `smoke` workspace.
  - `GET http://localhost:8080/hello.txt` ? `200`, body `"hello from serve.start test\n"`  the file we wrote came back correctly.
  
  **Round-trip verified:** `files.write` ? `serve.start` ? fetch ? served content matches.
  
  **One thing left:** the server is still running. Want me to `serve.stop` it (id `srv-1`)? That's a risky operation and will need your approval  I'd rather not leave an orphaned listener on port 8080.
  I wonder why I can't see the http://localhost:8080/hello.txt contents from another tab?
  Good question  a few likely causes, in order of probability:
  
  **1. The host is a different machine than your browser.** The service is `DESKTOP-RHOP8UF` on `localhost:7777`. If that host is a *remote* box (or a container/VM), then `localhost:8080` there is not `localhost:8080` in your browser tab. The `GET` I did succeeded because it ran *from the host's own network context*, not from your tab. That's the classic trap  the fetch proved the server works, not that it's reachable from your browser.
  
  **2. Bound to loopback only.** If `serve.start` bound to `127.0.0.1` rather than `0.0.0.0`, only processes on that host can reach it. Another tab on the same machine would still work, but anything off-host can't.
  
  **3. It's not actually running anymore.** If the server process got reaped, or the workspace-scoped server stops when its workspace context ends, you'd get connection-refused. Worth re-checking with `serve.list`.
  
  **4. CORS / mixed content.** If your app tab is `https://`, a plain `http://localhost:8080` fetch is blocked as mixed content. And if you're loading it as a fetch (not navigating), CORS headers matter. But a plain *navigation* to the URL in a new tab wouldn't hit CORS  so if even navigating fails, it's cause 1, 2, or 3.
  
  **Quick diagnosis:** run `serve.list` to confirm `srv-1` is still alive and see its bind address/port. If it's bound to `127.0.0.1` on a remote host, that's your answer  you'd need it to bind `0.0.0.0` and reach it via the host's real IP/hostname, not `localhost`.
  
  Want me to check `serve.list`?
  Yes please
  That's the answer: **`serve.list` returns an empty array  `srv-1` is gone.**
  
  So the server I started is no longer running. That's why your tab can't reach `http://localhost:8080/hello.txt`  it's connection-refused, not a CORS or binding issue. The earlier `GET` succeeded because the server was alive at that moment; it has since been reaped (workspace-scoped server processes apparently don't outlive their context, or the process was cleaned up after the task finished).
  
  **What this means**
  - Cause 1/2/4 from my earlier list are moot  it's cause 3: the process isn't there anymore.
  - The round-trip test was still valid  `files.write` ? `serve.start` ? fetch ? content matched  but the server is ephemeral, not a persistent daemon.
  
  **Options if you want it reachable from your tab**
  1. Re-run `serve.start` and fetch from your tab *immediately* while it's alive (approval needed again).
  2. Check whether the host has a way to keep servers alive across task boundaries (some hosts tie server lifetime to the task/workspace session).
  3. If it's a remote host, you'd also need `0.0.0.0` binding + the host's real address rather than `localhost`.
  
  Want me to restart it so you can try loading the URL right away?
  args: {
    "id": "local-7777",
    "operation": "serve.list",
    "args": {
      "workspaceId": "smoke"
    }
  }
  result: {
    "ok": true,
    "data": {
      "services": []
    }
  }
  I've restarted the host service. Can you try a new serve, on.another port please?
  I'll start a new server on a different port  that needs your approval.
  
  **Pending confirmation:**
  - **Service:** `local-7777`
  - **Operation:** `serve.start`
  - **Args:** `workspaceId: "smoke"`, `port: 8090`
  
  Approve and I'll start it, verify with a fetch, and report back the URL so you can try loading it from your tab right away.
  Approved
  Server is up on the new port. ?
  
  **Result**
  - `serve.start` ? server id `srv-2`, listening on `http://localhost:8090`, root = `smoke`.
  - `GET http://localhost:8090/hello.txt` ? `200`, body `"hello from serve.start test\n"`  still serving the file from earlier.
  
  **Try loading `http://localhost:8090/hello.txt` in your tab now**  it's alive at this moment.
  
  Note: given last time, it may get reaped once this task finishes. If your tab still can't reach it while it's confirmed running, that points to the host being a different machine than your browser (the `localhost` mismatch) rather than the process dying. Tell me what you see and I'll check `serve.list` to confirm whether it's still alive.
  ==
> context_files: [aiwb-file-0018, aiwb-file-0017, aiwb-file-0016, aiwb-file-0005, aiwb-file-0013, aiwb-file-0028, aiwb-file-0006, aiwb-file-0076, aiwb-file-0077, aiwb-file-0083, aiwb-file-0072, aiwb-file-0019, duckeng-file-0002, aiwb-file-0070, aiwb-file-0022, aiwb-file-0040, aiwb-file-0046, aiwb-file-0020, aiwb-file-0012, aiwb-file-0023, aiwb-file-0050, aiwb-file-0008, aiwb-file-0009, aiwb-file-0010, aiwb-file-0011, aiwb-file-0063, aiwb-file-0085, aiwb-file-0079, aiwb-file-0035]
> last_build_id: ""
> last_build_status: success

## PHASES {auto-phases-1}

### PHASE_0000_FOUNDATIONS {aiwb-phase-0000}
> description: Repo scaffold, shared contracts, IDB schema, Bus, Comlink smoke test.
> type: phase
> status: active
> tags: [foundation]
> acceptance: |
  - `npm install && npm run dev` boots the SPA at :5173.
  - Service Worker registers on load and reports "active" in the console.
  - Executor Worker connects via Comlink; a `ping` round-trip logs
    `pong` with a timestamp.
  - `BroadcastChannel('aiwb:bus')` delivers a typed event from main to
    SW and back.
  - `src/shared/types.ts` compiles cleanly with `tsc --noEmit` and
    exports SandboxManifest, TaskRecord, ToolCall, ToolResult, FSHandleRef.
  - `src/shared/idb.ts` opens the `aiwb` database with stores: tasks,
    sandboxes, fsHandles, kv. Upgrade path is versioned and safe to bump.
  - A `hauki round-trip aiwb.plan.ast.md` check passes with zero diff.
> depends_on: ""
> unblocks: [aiwb-phase-0001]

### PHASE_0001_OPFS_FS {aiwb-phase-0001}
> description: OPFS worker, local folder mount, File Explorer drawer.
> type: phase
> status: done
> tags: foundation,fs
> acceptance: |
  - `fs.opfs` facade supports list, read, write, mkdir, stat, delete,
    and streaming copy for files up to 500 MB.
  - `mountLocalFolder()` uses showDirectoryPicker, persists the handle
    in IDB fsHandles, and re-prompts permission on next session.
  - File Explorer drawer shows OPFS tree and mounted local folders;
    drag-and-drop uploads files into OPFS.
  - URL helpers resolve opfs://path and local://handleId/path to real
    handles from both main thread and Executor Worker.
  - Mount, copy 5 files into OPFS, reload, re-authorize, list — all work.
> depends_on: [aiwb-phase-0000]

### PHASE_0002_REGISTRY {aiwb-phase-0002}
> description: Sandbox manifest schema + registry persistence + Explorer UI (data only, no execution).
> type: phase
> status: done
> tags: registry
> acceptance: |
  - Manifest schema is validated with zod; permission enum is frozen.
  - SandboxRegistry supports register/list/get/update/unregister and
    persists manifests to IDB and scripts to opfs://sandboxes/<id>/<ver>.js.
  - Sandbox Explorer UI lists registered sandboxes, shows manifest JSON,
    supports delete and duplicate-and-edit.
  - Three seed manifests are shipped: file-indexer, text-summarizer,
    transcriber (scripts stubbed).
  - Manifests survive reload; validation rejects malformed entries.
> depends_on: [aiwb-phase-0001]

### PHASE_0003_RUNTIME {aiwb-phase-0003}
> description: Durable task queue + Executor Worker + Service Worker coordinator.
> type: phase
> status: done
> tags: [runtime, worker, sw]
> acceptance: |
  - IDB queue with atomic claimNext(); states queued, running, completed,
    failed, cancelled, interrupted.
  - Executor Worker loads sandbox script from OPFS, injects a scoped
    capability API (fs, fetch, progress, log, checkpoint, params),
    enforces manifest permissions.
  - Service Worker acts only as coordinator: on activate and periodicsync,
    scans for stale tasks (heartbeat > 60s) and marks them interrupted.
  - Checkpoint/resume: ctx.checkpoint persists a JSON blob; on resume
    ctx.resumeData is populated.
  - file-indexer runs end-to-end over 100 OPFS files; killing the tab
    mid-run and reopening resumes from the last checkpoint.
> depends_on: [aiwb-phase-0002]

#### aiwbask-0012 {aiwb-task-0012}
> type: task
> status: done
> priority: high
> description: Main thread should trigger SW scan on app start
> notes: "The SW's activate handler only fires on install/update — a plain page reload doesn't trigger the stale-task scan. Add to main.tsx: after navigator.serviceWorker.ready resolves, post { type: 'sw:scan' } to reg.active. This makes the resume-after-kill flow work as designed (reopen tab → task becomes interrupted → user retries). Without this, tasks stay running after a reload until some other trigger fires."

### PHASE_0004_AI_BRIDGE {aiwb-phase-0004}
> description: DeepSeek client + tool registry + streaming loop + Chat UI.
> type: phase
> status: done
> tags: [ai, chat]
> acceptance: |
  - DeepSeek client (OpenAI SDK, baseURL https://api.deepseek.com) streams
    tokens and detects tool_calls.
  - Tool registry exposes: listSandboxes, getSandbox, createSandbox,
    mountLocalFolder, copyLocalToOPFS, listOPFSFiles, readOPFSFile,
    enqueueTask, getTaskStatus, cancelTask, getActiveSandboxes,
    getRunningTasks.
  - createSandbox guardrails: reject eval / new Function; require explicit
    net:* permission declaration; show diff-preview before registering.
  - Chat UI shows streaming bubbles and collapsible tool-call traces.
  - End-to-end: "index my recordings" → AI creates task → Run → completion
    reported in chat with a link to open the output folder.
> depends_on: [aiwb-phase-0003]

### PHASE_0005_TASK_UI {aiwb-phase-0005}
> description: Task Manager UI, run dialog, live updates, error surfaces.
> type: phase
> status: done
> tags: [ui]
> acceptance: |
  - Task list shows id, sandbox, status badge, progress bar, elapsed time,
    actions: cancel / retry / inspect.
  - Live updates via BroadcastChannel; fallback to 1s polling.
  - Task detail drawer shows params, log tail, progress events, result
    JSON, "open output" link.
  - Run dialog renders a form from manifest.inputSchema (JSON Schema).
  - Two concurrent tasks: one cancelled mid-run, one completes — both
    reflected correctly. Errors surface with source line info.
> depends_on: [aiwb-phase-0004]

### PHASE_0006_V1_RELEASE {aiwb-phase-0006}
> description: PWA packaging, diagnostics panel, settings, docs, v1.0 tag.
> type: phase
> status: done
> tags: [release]
> acceptance: |
  - PWA manifest + SW app-shell cache; app works offline for shell.
  - Diagnostics panel reports versions, SW state, IDB quota, OPFS usage.
  - Settings: DeepSeek API key (IDB, never localStorage), model select,
    concurrency limit.
  - README.md, sandbox authoring guide, tool reference shipped.
  - Vitest + Playwright smoke: register → enqueue → resume passes CI.
  - v1.0 tag created; v1.0 defines "done" as the five success criteria
    in GOAL being demonstrably satisfied.
> depends_on: [aiwb-phase-0005]

### PHASE_0007_V2_REMOTE {aiwb-phase-0007}
> description: Remote services & remote sandboxes via pluggable SandboxProvider.
> type: phase
> status: pending
> tags: [v2, remote]
> acceptance: |
  - SandboxProvider interface; LocalProvider wraps the v1 stack; RemoteProvider
    speaks HTTP/WebSocket to a serv.
  - Manifest gains runtime: "local" | "remote" | "any" and endpoints field.
  - Task Manager groups tasks by provider; AI selects provider from hints.
  - net:fetch enforces a single egress point with allowlist + user consent.
  - ai:complete and ai:transcribe capabilities available; user sees endpoints.
  - Task promotion: a local task can be lifted to remote; local record
    becomes a projection of remote status.
  - Per-provider auth tokens in IDB; AI can configureProvider() with
    explicit user confirmation.
> depends_on: [aiwb-phase-0006]

## DECISIONS {auto-decisions-1}

### DECISION_UI_FRAMEWORK {aiwb-decision-0001}
> description: Preact + htm for UI islands; no JSX build step.
> type: decision
> rationale: |
  Tiny (~4 KB), zero-config, works inside Web Components, no build-time
  JSX. Keeps the Vite config trivial and the SPA's footprint honest.
> alternative_rejected: |
  React (too heavy, overkill for the UI), Svelte (extra toolchain),
  vanilla DOM (more boilerplate than the win).
> cost: Slightly less ergonomic dev experience; no ecosystem components.

### DECISION_WORKER_TOPOLOGY {aiwb-decision-0002}
> description: Executor Worker does compute; Service Worker coordinates only.
> type: decision
> rationale: |
  Browsers suspend Service Workers after 30s–5min idle. Compute must run
  in a dedicated Worker that lives with the tab. The SW is a good
  coordinator for periodicsync wake-ups and stale-heartbeat scans.
> alternative_rejected: |
  All-in-SW (unreliable long-running tasks), no SW (loses periodicsync
  and background wake-ups).
> cost: Two worker contexts to keep in sync via BroadcastChannel.

### DECISION_SANDBOX_ISOLATION {aiwb-decision-0003}
> description: Each sandbox instance runs in its own dedicated Worker via blob URL import.
> type: decision
> rationale: |
  True isolation per manifest. A sandbox that misbehaves is contained.
  Permissions are enforced by the capability API injected into the worker,
  not by trusting the script.
> alternative_rejected: |
  Shared worker with a capability wrapper (fragile isolation), iframe
  sandbox (worse OPFS access story), remote execution (v2, not v1).
> cost: Worker startup latency per task; harder cross-task sharing.

### DECISION_TASK_DURABILITY {aiwb-decision-0004}
> description: IDB-backed queue with heartbeat + checkpoint/resume.
> type: decision
> rationale: |
  IDB is durable, accessible from main + workers + SW, and survives SW
  termination. Heartbeat detects crashed tasks; checkpoints let long
  tasks resume after tab reload.
> alternative_rejected: |
  In-memory queue (loses everything on reload), localStorage (blocked in
  workers), server-backed queue (defeats local-first).
> cost: Manual checkpointing discipline in sandbox authors.

### DECISION_TOOL_SAFETY {aiwb-decision-0005}
> description: Diff-preview required before createSandbox registers any AI-authored script.
> type: decision
> rationale: |
  The trust boundary is between AI output and the user's machine.
  Showing the manifest + script diff before registration catches
  hallucinated permissions, unexpected endpoints, and bad code.
> alternative_rejected: |
  Auto-register + audit log (too easy to miss), block AI-authored
  scripts entirely (kills the core feature).
> cost: One extra click per new sandbox. Worth it.

### DECISION_OPFS_LIBRARY {aiwb-decision-0006}
> description: opfs-worker for OPFS access; idb for IndexedDB; comlink for RPC.
> type: decision
> rationale: |
  opfs-worker gives a stable Node-like API across worker contexts and
  handles the quirks of sync access handles. idb has the cleanest typed
  surface. Comlink is transport-agnostic, ready for the v2 WebRTC/HTTP
  transports without code churn.
> alternative_rejected: |
  Hand-rolled OPFS code (too my edge cases), dexie (larger than needed),
  custom RPC (reinvents Comlink)> cost: One more dependency each; all small, all MIT.

### DECISION_REMOTE_TRANSPORT {aiwb-decision-0007}
> description: v2 remote transport is WebSocket primary, HTTP fallback.
> type: decision
> rationale: |
  Progress streaming and cancellation are the hard requirements for a
  Task Manager that groups local and remote tasks. WebSocket gives both
  naturally; HTTP fallback covers restrictive networks.
> alternative_rejected: Server-Sent Events (one-way, awkward cancel), polling (high latency).
> cost: A WebSocket server in v2 — out of scope for v1.

### DECISION_BUILD_TOOLING {aiwb-decision-0008}
> description: Vite + Typeript + vitest; Playwright for smoke tests only.
> type: decision
> rationale: |
  Vite's worker + SW import syntax and dev server are the smoothest for
  this shape. vitest covers unit tests; Playwright is used only for
  end-to-end smoke so the suite stays fast.
> alternative_rejected: |
  webpack (heavier), no bundler (can't ship workers cleanly), all-Playwright
  (slow feedback loop).
> cost: Playwright adds a browser binary to CI.

## TESTS {auto-tests-1}

### TEST_OPFS_ROUNDTRIP {aiwb-test-0001}
> description: OPFS facade read/write/delete round-trips through the worker.
> type: test
> phase: aiwb-phase-0001
> status: passed
> case: |
  Main thread calls fs.opfs.write("test/hello.txt", "hi"). Then calls
  fs.opfs.read("test/hello.txt") and fs.opfs.list("test").
  Then deletes the file and lists again.
> expect: |
  write resolves; read returns "hi"; list contains "hello.txt"; after
  delete, list is empty. All calls resolve within 500 ms each.
> guards_against: [aiwb-decision-0002, aiwb-decision-0006]

### TEST_LOCAL_MOUNT_RELOAD {aiwb-test-0002}
> scription: Mounted local folder handle survives reload and re-prompts permission.
> type: test
> phase: aiwb-phase-0001
> status: passed
> case: |
  Mount ~/Recordings, copy 5 files to OPFS. Reload the page. Observe
  the re-authorize banner. Grant permission. List files again.
> expect: |
  Handle is stored in IDB; after reload, permission prompt fires and
  after grant, both OPFS files and local mount list correctly.
> guards_against: [aiwb-decision-0004]

### TEST_SANDBOX_REGISTER {aiwb-test-0003}
> description: Sandbox manifest validation rejects malformed entries; scripts persist to OPFS.
> type: test
> phase: aiwb-phase-0002
> status: passed
> case: |
  Register a valid manifest + script; register an invalid one missing
  permissions; list; get valid; get invalid.
> expect: |
  Valid: register resolves, list includes it, script exists at
  opfs://sandboxes/<id>/<ver>.js. Invalid: register rejects with a zod
  error; list unchanged.
> guards_against: [aiwb-decision-0003, aiwb-decision-0006]

### TEST_TASK_RESUME_AFTER_RELOAD {aiwb-test-0004}
> description: A running task that hits tab close resumes from last checkpoint.
> type: test
> phase: aiwb-phase-0003
> status: passed
> case: |
  Enqueue file-indexer over 100 OPFS files with checkpoint every 20.
  Kill the tab when progress reaches 40. Reopen.
> expect: |
  Task record shows interrupted then running again. Progress resumes
  from 40 (or the nearest checkpoint ≤ 40). Completes all 100 within
  2x the baseline time.
> guards_against: [aiwb-decision-0002, aiwb-decision-0004]

### TEST_TOOL_LIST_SANDBOXES {aiwb-test-0005}
> description: AI can discover existing sandboxes via listSandboxes tool.
> type: test
> phase: aiwb-phase-0004
> status: passed
> case: |
  Seed two sandboxes. In chat, ask "what can you do?". Observe the AI's
  tool call trace.
> expect: |
  Tool trace shows listSandboxes called once; AI's reply references the
  two sandbox names and offers relevant next actions.
> guards_against: [aiwb-decision-0005]

### TEST_FULL_FLOW_SUMMARIZE {aiwb-test-0006}
> description: The v1.0 success scenario end-to-end.
> type: test
> phase: aiwb-phase-0006
> status: passed
> case: |
  Fresh user. Paste DeepSeek key. Create ~/Notes with 3 .md files.
  Ask "summarize every .md in ~/Notes". Follow AI prompts to mount and
  run. Watch task progress; close tab mid-run; reopen.
> expect: |
  AI authors or reuses text-summarizer, mounts ~/Notes, enqueues a task,
  and reports completion. After reload, task either completed or resumes
  and completes. Output .md files exist in OPFS; user can open them from
  Task Manager. No file bytes appear in network panel; only DeepSeek API
  calls.
> guards_against: [aiwb-goal-0001]

## WORK_ROOT {aiwb-root-0001}
> description: All file paths in this AST-MD are relative to this root.
> type: root
> path: /mnt/mesh_shared/HAUKI/ai-workbench
> alt_win: %LOCALAPPDATA%\aiwb
> note: |
  Work root is intentionally the hauki repo's ai-workbench directory so
  that `hauki develop` / `hauki accept` operate on e same tree the SPA
  is built from. If the directory does not yet exist, the first round
  creates it along with package.json.
  The hauki harness lives at /mnt/mesh_shared/HAUKI/hauki-thin-client
  (separate repo). This plan file manages the ai-workbench SPA only.
  When the AI needs to reference harness behavior, cite it by name; do
  not assume files under work_root.
> overrides: |
  If work_root is not writable, fall back to the folder containing this
  AST-MD file. Use `--root=<path>` to override explicitly.

## SOURCE FILES {auto-source-files-1}

### FILE_PACKAGE_JSON {aiwb-file-0001}
> description: Root package.json for the SPA — deps, scripts, dev port.
> type: file
> path: package.json
> role: target
> include: full
> status: active
> responsibilities: |
  - Dependencies: preact, htm, idb, comlink, opfs-worker, zod, openai.
  - Dev dependencies: vite, typescript, vitest, playwright.
  - Scripts: dev (vite :5173), build, preview, test, test:e2e, tsc.
  - No config inline; settings live in vite.config.ts.

### FILE_VITE_CONFIG {aiwb-file-0002}
> description: Vite config with worker + SW entry points and TS strictness.
> type: file
> path: vite.config.ts
> role: target
> include: full
> status: active
> responsibilities: |
  - Alias @/* to src/*.
  - Ensure worker imports resolve (Vite defaults).
  - Ensure public/sw.js is served at root.
  - Define DeepSeek baseURL constant via env, default to https://api.deepseek.com.

#### duckeng-file-0001 {duckeng-file-0001}
> type: file
> description: "TODO: describe local.ts"
> path: src/fs/local.ts
> role: target
> include: full
> status: active

#### duckeng-file-0002 {duckeng-file-0002}
> type: file
> description: "TODO: describe files.tsx"
> path: src/ui/files.tsx
> role: target
> include: full
> status: active

### FILE_TSCONFIG {aiwb-file-0003}
> description: TypeScript strict config, ES2022 target, DOM + WebWorker libs.
> type: file
> path: tsconfig.json
> role: target
> include: full
> status: active
> responsibilities: |
  - strict: true, noUncheckedIndexedAccess: true, noImplicitOverride: true.
  - lib: ["ES2022", "DOM", "DOM.Iterable", "WebWorker"].
  - moduleResolution: "bundler". Types: ["vite/client"].

### FILE_INDEX_HTML {aiwb-file-0004}
> description: Single HTML entry point; loads main.tsx; registers SW.
> type: file
> path: index.html
> role: target
> include: full
> status: active
> responsibilities: |
  - Loads /src/app/main.tsx as a module.
  - Includes PWA manifest link.
  - No inline scripts except SW registration bootstrap.

### FILE_TYPES {aiwb-file-0005}
> description: Shared type contracts — the type boundary everything else respects.
> type: file
> path: src/shared/types.ts
> role: target
> include: full
> status: active
> responsibilities: |
  - SandboxManifest, Permission enum, InputSchema, TaskRecord, TaskStatus,
    ProgressEvent, FSHandleRef, ToolCall, ToolResult, BusEvent union.
  - All cross-boundary payloads typed here; workers import from here only.

### FILE_IDB {aiwb-file-0006}
> description: IndexedDB wrapper with versioned schema and typed helpers.
> type: file
> path: src/shared/idb.ts
> role: target
> include: full
> tatus: active
> responsibilities: |
  - openDB with schema v1: stores tasks, sandboxes, fsHandles, kv.
  - Generic get/put/delete/query helpers typed against the schema.
  - Atomic claimNext() for tasks.

### FILE_BUS {aiwb-file-0007}
> description: BroadcastChannel wrapper with typed pub/sub and Comlink-friendly surface.
> type: file
> path: src/shared/bus.ts
> role: target
> include: full
> status: active
> responsibilities: |
  - Channel name: "aiwb:bus".
  - publish(event: BusEvent), subscribe(eventType, handler).
  - Never throws on closed channel; logs a warning instead.

### FILE_MAIN {aiwb-file-0008}
> description: App entry — mounts the shell, registers SW, wires Comlink smoke test.
> type: file
> path: src/app/main.tsx
> role: target
> include: full
> status: active
> responsibilities: |
  - Registers SW on load.
  - Instantiates Executor Worker and wraps with Comlink.
  - Renders <App /> (Preact island).
  - Executes the Phase 0 smoke: ping → Executor → SW → back, logs "ping ok".

### FILE_APP {aiwb-file-0009}
> description: Top-level Preact shell — three-pane layout with collapsed panels.
> type: file
> path: src/app/App.tsx
> role: target
> include: full
> status: active
> responsibilities: |
  - Three panes: Chat (left), Tasks (bottom-right), Files/Sandboxes tabs
    (top-right). Panels are collapsible.
  - For Phase 0: only renders placeholder panes plus a status bar
    showing "SW active" and "Executor Worker connected".

### FILE_EXECUTOR_WORKER {aiwb-file-0010}
> description: Dedicated worker that will host the sandbox runtime (Phase 3).
> type: file
> path: src/workers/executor.ts
> role: target
> include: full
> status: active
> responsibilities: |
  - Phase 0: exposes ping() via Comlink returning { pongAt: number }.
  - Phase 3 will add: capability API injection, script loading from OPFS,
    permission enforcement, progress/log/checkpoint emitters.

### FILE_OPFS_WORKER {aiwb-file-0011}
> description: Worker hosting opfs-worker facade (Phase 1).
> type: file
> path: src/workers/opfs.ts
> role: target
> include: full
> status: active
> responsibilities: |
  - Phase 0: stub only, exposes nothing.
  - Phase 1: full OPFS facade behind Comlink per DECISION_OPFS_LIBRARY.

### FILE_SW_COORDINATOR {aiwb-file-0012}
> description: Service Worker — coordinator only, never compute.
> type: file
> path: public/sw.js
> role: target
> include: full
> status: active
> responsibilities: |
  - Phase 0: install/activate, claim clients, respond to a "sw:ping"
    broadcast with "sw:pong".
  - Phase 3+: periodicsync handler scanning stale tasks (heartbeat > 60s)
    and marking interrupted; task.enqueued broadcast handler that wakes
    Executor Worker in a live client.
  - Phase 6: app-shell cache.

### FILE_REGISTRY {aiwb-file-0013}
> description: SandboxRegistry — CRUD over manifests and scripts (Phase 2).
> type: file
> path: src/sandbox/registry.ts
> role: target
> include: full
> status: active
> responsibilities: |
  - Phase 2: register/list/get/update/unregister.
  - Persist manifests to IDB sandboxes store; scripts to
    opfs://sandboxes/<id>/<ver>.js.
  - Validate manifests with zod; permission enum frozen.

### FILE_QUEUE {aiwb-file-0014}
> description: Task queue over IDB with atomic claim and heartbeat (Phase 3).
> type: file
> path: src/sandbox/queue.ts
> role: target
> include: full
> status: active
> responsibilities: |
  - Phase 3: enqueue, claimNext, cancel, retry, get, list, heartbeat.
  - State machine: queued → running → completed | failed | cancelled | interrupted.
  - Exposes atomic claimNext() and stale-detection helper.

### FILE_RUNTIME {aiwb-file-0015}
> description: Sandbox runtime — script loader + capability API (Phase 3).
> type: file
> path: src/sandbox/runtime.ts
> role: target
> include: full
> status: pending
> responsibilities: |
  - Phase 3: fetch script blob from OPFS, import via blob URL, call its
    main(ctx) with the capability API.
  - Enforce manifest permissions on each capability call.
  - Wire progress/log/checkpoint to IDB task records.

### FILE_DEEPSEEK {aiwb-file-0016}
> description: DeepSeek API client using OpenAI SDK with streaming + tool calls.
> type: file
> path: src/ai/deepseek.ts
> role: target
> include: full
> status: active
> responsibilities: |
  - Phase 4: stream completion with tools; parse tool_cal; expose
    async generator for the chat loop.
  - Base URL https://api.deepseek.com; API key from IDB settings.

### FILE_TOOLS {aiwb-file-0017}
> description: createSandbox warns on duplicate permission+description overlap unless intentional=true.
> type: file
> path: src/ai/tools.ts
> role: target
> include: full
> status: active
> responsibilities: |
  - Phase 4: register each tool with schema + handler.
  - createSandbox guardrails: reject eval / new Function, require
    net:* permission declarations, return diff-preview payload to the
    caller for the UI confirmation step.

### FILE_BRIDGE {aiwb-file-0018}
> description: System prompt now lists available sandboxes and states reuse-first policy.
> type: file
> path: src/ai/bridge.ts
> role: target
> include: full
> status: active
> responsibilities: |
  - Phase 4: stream tokens, detect tool_calls, dispatch via tools.ts,
    feed results back, loop until plain text response.
  - Emit tool-call trace events on the Bus so the Chat UI can render
    collapsible traces.

### FILE_CHAT_UI {aiwb-file-0019}
> description: Chat UI panel with message list, streaming render, and collapsible tool-call trace.
> type: file
> path: src/ui/chat.tsx
> role: target
> include: full
> responsibilities: |
  - Phase 4: renders messages, streaming text, tool traces.
  - Inline actions: "Open task", "View file", "Confirm sandbox".

> status active

### FILE_TASKS_UI {aiwb-file-0020}
> description: Task Manager panel — list, detail drawer, run dialog.
> type: file
> path: src/ui/tasks.tsx
> role: target
> include: full
> status: legacy
> responsibilities: |
  - Phase 5: task list with live updates, detail drawer, run dialog
    derived from manifest.inputSchema.

### FILE_FILES_UI {aiwb-file-0021}
> description: File Explorer drawer — OPFS tree, mounts, upload.
> type: file
> path: src/ui/files.tsx
> role: target
> include: full
> status: active
> responsibilities: |
  - Phase 1: OPFS tree + mounted folder trees, drag-and-drop upload,
    re-authorize banner for stale handles.

### FILE_SANDBOXES_UI {aiwb-file-0022}
> description: Sabox Explorer tab — list, view manifest, edit, delete.
> type: file
> path: src/ui/sandboxes.tsx
> role: target
> include: full
> status: active
> responsibilities: "- Phase 2: list sandboxes, show manifest JSON, delete, duplicate-and-edit."

### FILE_PWA_MANIFEST {aiwb-file-0023}
> description: PWA manifest for install + standalone mode.
> type: file
> path: public/manifest.webmanifest
> role: target
> include: full
> status: active
> responsibilities: "- Phase 6: name, icons, start_url, display: standalone, theme colors."

### FILE_README {aiwb-file-0024}
> description: README — quickstart, architecture diagram, sandbox authoring guide.
> type: file
> path: README.md
> role: target
> include: full
> status: active
> responsibilities: |
  - Phase 6: quickstart, API key setup, sandbox authoring guide, tool
    reference, link to this AST-MD.

### FILE_HAUKI_PLAN {aiwb-file-0025}
> description: This AST-MD plan file itself — the source of truth for iterations.
> type: file
> path: aiwb.plan.ast.md
> role: reference
> include: excerpt
> status: active
> note: |
  The harness reads this file every round. `include: excerpt` keeps the
  brief from bloating; the harness loads the STATE, PHASES, and NOW
  sections in addition to the excerpt.

### aiwb-file-0028 {aiwb-file-0028}
> type: file
> path: src/sandbox/manifest.ts
> role: target
> include: full
> status: active
> description: Zod schema for SandboxManifest and frozen Permission enum

### aiwb-file-0029 {aiwb-file-0029}
> type: file
> path: src/sandbox/registry.ts
> role: target
> include: full
> status: active
> description: "SandboxRegistry CRUD over IDB sandboxes store and opfs://sandboxes scripts"

### aiwb-file-0030 {aiwb-file-0030}
> type: file
> path: src/ui/sandboxes.tsx
> role: target
> include: full
> status: active
> description: Sandbox Explorer panel with list, view manifest, delete, duplicate, seed install

### aiwb-file-0031 {aiwb-file-0031}
> type: file
> path: src/sandbox/seeds/file-indexer.ts
> role: target
> include: full
> status: active
> description: Seed manifest and stub script for file-indexer sandbox

### aiwb-file-0032 {aiwb-file-0032}
> type: file
> path: src/sandbox/seeds/tt-summarizer.ts
> role: target
> include: full
> status: active
> description: Seed manifest and stub script for text-summarizer sandbox

### aiwb-file-0033 {aiwb-file-0033}
> type: file
> path: src/sandbox/seeds/transcriber.ts
> role: target
> include: full
> status: active
> description: Seed manifest and stub script for transcriber sandbox

### aiwb-file-0034 {aiwb-file-0034}
> type: file
> path: src/sandbox/queue.ts
> role: target
> include: full
> status: active
> description: Task queue with enqueue/list/claim/start/finish/fail/cancel/retry plus delete and deleteTerminal for terminal-state cleanup

### aiwb-file-0035 {aiwb-file-0035}
> type: file
> path: src/shared/settings.ts
> role: target
> include: full
> status: active
> description: Settings helper backed by existing kv store (get/set/getSettings/setSettings/clearSettings)

### aiwb-file-0036 {aiwb-file-0036}
> type: file
> path: src/ai/deepseek.ts
> role: target
> include: full
> status: active
> description: DeepSeek client wrapper using openai SDK with streaming chat + tool calls

### aiwb-file-0037 {aiwb-file-0037}
> type: file
> path: src/ai/tools.ts
> role: target
> include: full
> status: active
> description: Tool registry with stubbed handlers (fs_read/fs_write/fs_list/shell_exec) and OpenAI tool schema conversion

### aiwb-file-0038 {aiwb-file-0038}
> type: file
> path: src/ai/bridge.ts
> role: target
> include: full
> status: active
> description: Streaming agent loop that calls DeepSeek, dispatches tool calls, and feeds results back

### aiwb-file-0040 {aiwb-file-0040}
> type: file
> path: src/ui/sandbox-preview.tsx
> role: target
> include: full
> status: active
> description: Sandbox install confirmation dialog — manifest summary, permission badges, script preview, Install/Reject actions

### aiwb-file-0041 {aiwb-file-0041}
> type: file
> path: src/ui/tasks.tsx
> role: target
> include: full
> status: active
> description: "Task Manager panel with task list, status badges, progress bars, elapsed time, cancel/retry actions, live task:updated updates"

### aiwb-file-0050 {aiwb-file-0050}
> type: file
> path: src/app/styles.css
> role: target
> include: full
> status: active
> description: Minimal dark-mode CSS for app shell, chat, tasks, files drawer, sandboxes panel, modals, and approval cards

### aiwb-file-0042 {aiwb-file-0042}
> type: file
> path: src/app/audio-decode-service.ts
> role: target
> include: full
> status: active
> description: Main-thread BroadcastChannel service that decodes audio via AudioContext.decodeAudioData and resamples to 16kHz mono Float32 for worker ctx.audio.decode

### aiwb-file-0026 {aiwb-file-0026}
> type: file
> path: public/manifest.webmanifest
> role: target
> include: full
> status: active
> description: PWA manifest (name, icons, standalone, theme colors)

### aiwb-file-0027 {aiwb-file-0027}
> type: file
> path: README.md
> role: target
> include: full
> status: active
> description: README — quickstart, architecture, sandbox authoring, tools, permissions

### aiwb-file-0028.1 {aiwb-file-0028.1} {auto-aiwb-file-0028-1-aiwb-file-0028-1-jzogs3}
> type: file
> path: docs/sandbox-authoring.md
> role: target
> include: full
> status: active
> description: Sandbox authoring guide with manifest fields, script format, capability API

### aiwb-file-0046 {aiwb-file-0046}
> type: file
> path: src/ui/settings-dialog.tsx
> role: target
> include: full
> status: active
> description: Settings dialog for entering apiKey, baseUrl, model, temperature, maxTokens; persists via shared/settings

### aiwb-file-0060 {aiwb-file-0060}
> type: file
> path: src/sandbox/selftest.ts

### aiwb-file-0061 {aiwb-file-0061}
> type: file
> path: scripts/test-sandbox-api.mjs

### aiwb-file-0062 {aiwb-file-0062}
> type: file
> path: scripts/README.md

### aiwb-file-0063 {aiwb-file-0063}
> type: file
> path: src/workers/response.ts

### aiwb-file-0070 {aiwb-file-0070}
> type: file
> path: src/ui/mini-browser.tsx
> role: target
> include: full
> status: active
> description: Floating OPFS-only mini-browser panel (Preact + htm) with drag/resize, path navigation, and inline rendering of html/images/text/downloads.

### aiwb-file-0071 {aiwb-file-0071}
> type: file
> path: src/shared/chat-store.ts
> role: target
> include: full
> status: active
> description: IDB-backed chat persistence (list/get/save/delete/create)

### aiwb-file-0072 {aiwb-file-0072}
> type: file
> path: src/ui/chats-sidebar.tsx
> role: target
> include: full
> status: active
> description: Sidebar listing chats with switch/new/rename/delete

### aiwb-file-0076 {aiwb-file-0076}
> type: file
> path: src/services/types.ts
> role: target
> include: full
> status: active
> description: Service registry data types (Service, ServiceKind, ServiceOwner, ServiceStatus)

### aiwb-file-0077 {aiwb-file-0077}
> type: file
> path: src/services/registry.ts
> role: target
> include: full
> status: active
> description: Service registry CRUD over IDB services store (register/list/get/update/remove)

### aiwb-file-0079 {aiwb-file-0079}
> type: file
> path: src/services/discover.ts
> role: target
> include: full
> status: active

### aiwb-file-0080 {aiwb-file-0080}
> type: file
> path: src/services/http.ts
> role: target
> include: full
> status: active

### aiwb-file-0081 {aiwb-file-0081}
> type: file
> path: scripts/mock-host.mjs
> role: target
> include: full
> status: active

### aiwb-file-0082 {aiwb-file-0082}
> type: file
> path: scripts/test-services.mjs
> role: target
> include: full
> status: active

### aiwb-file-0083 {aiwb-file-0083}
> type: file
> path: src/services/call.ts
> role: target
> include: full
> status: active

### aiwb-file-0084 {aiwb-file-0084}
> type: file
> path: src/services/call.test.ts
> role: target
> include: full
> status: active

### aiwb-file-0085 {aiwb-file-0085}
> type: file
> path: /tmp/aiwb-host-src.txt
> role: target
> include: full
> status: active

## SPEC {auto-spec-0001}

### PROJECT_RULES {aiwb-spec-0001}
> description: Long-lived rules the AI must respect across every phase.
> type: spec
> version: v1
> doc: |
  ## Architectural invariants
  - The Service Worker NEVER runs compute. It coordinates. Executor
    Worker runs compute. This is not negotiable (DECISION_WORKER_TOPOLOGY).
  - Every cross-boundary payload is typed in src/shared/types.ts. No
    `any` across worker / SW / main boundaries.
  - Every sandbox manifest declares its permissions. Undeclared capability
    calls must throw at runtime, not warn.
  - AI-authored sandboxes require a diff-preview before registration
    (DECISION_TOOL_SAFETY). No exceptions.
  - All durable state lives in IndexedDB. OPFS is for file bytes. No
    state in memory that isn't backed by IDB.
  - The user's API key never leaves IDB. No logs, no events, no chat
    traces include it.
  
  ## File conventions
  - All imports use @/* alias (maps to src/*).
  - Components are .tsx with Preact + htm; no JSX pragma comments needed.
  - Tests are colocated as *.test.ts next to source; e2e tests live under
    tests/e2e/.
  - Each new file gets an INSERT file node in the same round it is
    created. Patches to unregistered files are refused by the harness.
  - Next free id: aiwb-file-0078
  
  ## Error handling
  - Errors crossing a Comlink boundary are wrapped in a typed Result
    shape, not thrown raw. Type: { ok: true, value } | { ok: false, error }.
  - Task failures record the sandbox script line when possible.
  - Every catch that hides an error must log a reason (never silently
    swallow).
  
  ## Performance budgets
  - Bundle (JS, gzip): < 200 KB initial.
  - Comlink round-trip on the main↔Executor path: < 5 ms locally.
  - OPFS write of 10 MB file: < 300 ms.
  - Task UI update latency from worker progress event: < 200 ms.
  
  ## Lessons learned (append as discovered)
  - (empty at bootstrap)
  
  ## Executor API (as of Phase 3 round 2)
  The executor worker's Comlink API is { ping, run }. Method name is `run(taskId)`,
  not `runTask` (which is the internal function name). main.tsx exposes the proxy
  as window.__executor under import.meta.env.DEV. Queue layer functions: window.__queue.
  
  ## Boot-time interrupt (Phase 3, single-tab assumption)
  On app boot, markAllRunningInterrupted() marks all 'running' tasks as
  'interrupted'. This assumes single-tab usage: on page load, no worker in
  this session is running a task, so any 'running' task in IDB is orphaned
  from a dead worker.
  
  Multi-tab limitation: if tab A is running a task and tab B is opened or
  reloaded, tab B's boot will mark tab A's running task as interrupted —
  even though tab A's worker is still executing it. When tab A later calls
  queue.finish(), the state machine will refuse (task is 'interrupted',
  not 'running'), causing a lost result.
  
  Phase 3 scope is single-tab. Multi-tab safety requires either:
    (a) worker liveness beacons (BroadcastChannel + SW tracks live workers)
    (b) navigator.locks per task (worker holds lock; lock released = dead)
    (c) per-tab task ownership (workerId matched against live clients)
  Deferred to Phase 6+.
  
  The SW's 60s STALE_MS scan remains as a fallback for the "worker crashed
  while tab alive, no reload" case. It won't fire automatically (no timer),
  only on activate/periodicsync/sw:scan — so this case is effectively
  detected only on the next app boot or manual trigger, which is acceptable
  for v1.
  
  ## Text-first interaction (UX principle, added after Phase 4)
  The chat interface is the PRIMARY surface. Every capability reachable via a UI
  control ST also be reachable via natural language and/or typed commands:
  
    - Confirmation: user can type "approved" OR click a Run button.
      The AI accepts both. The confirmation protocol is:
        * Chat path — user's next message ("approved", "yes", "go ahead")
          → AI re-calls the tool with approved:true
        * Button path — Run button in the trace → runTool(..., approved:true)
      Both produce the same result. Neither is required.
  
    - Action surface: AI can list/enqueue/inspect/author via chat. Buttons
      (Run, Reject, Clear, Install seeds) are PROGRESSIVE ENHANCEMENT for
      users who prefer visual affordances. They are never the only path.
  
    - Reasoning: many users (managers, non-technical) get lost in button
      interfaces and prefer written interaction where they can read the
      AI's reasoning before committing. Conversely, power users want buttons
      for speed. Both must work; neither must be mandatory.
  
    - The AI should NEVER assume a user saw/clicked a button. The chat
      protocol is authoritative. A user who types "approved" from a phone
      with buttons hidden, or types it hours later, must work identically
      to a click.
  
    - Corollary: every button in the UI has a text equivalent documented in
      DEFAULT_SYSTEM so the AI knows to offer it. e.g., after a Run gate:
      "You can click Run, or reply 'approved' to proceed — either works."
  
  ## WASM trial by fire (Phase 5, observed)
  Transcriber sandbox authoring took 6+ iterations, each exposing a different
  constraint:
  
    1. AudioContext not in worker              → worker limits real
    2. CDN lib sub-import resolution in blob   → blob URL base scheme not hierarchical
    3. UMD wrapper + new Function              → guardrail rejected (correctly)
    4. UMD wrapping didn't attach to global    → module scope differs from script
    5. Partial UMD bundle                      → replace() on undefined
    6. writeText is not a function (1m26s in)  → ran full pipeline, failed last line
  
  Lesson: each failure is a *capability gap* dressed up as a debugging session.
  The 1m26s run proves the underlying compute works once the correct primitives
  exist. The fix wasn't "debug harder" — it was "add ctx.audio.decode as a
  first-class capability so future audio sandboxes don't have to fight library
  loing".
  
  Pattern for future capability additions:
    - If AI hits the SAME wall 2+ times → it's a capability gap, not a fixable
      bug. Add the capability, don't push the AI to work around it.
    - Capabilities that came from this pattern: ctx.audio.decode (this session).
      Candidates for future: ctx.ai.complete (LLM calls), ctx.crypto.hash,
      ctx.image.resize — anything with a native browser API unavailable in
      workers or with a WASM-loading dance.

### aiwb-spec-0002 {aiwb-spec-0002}
> type: spec
> description: "Meta-harness: AI-driven state planning"
> version: v1
> doc: |
  Future hauki feature. A meta layer reads the product plan + current state
    and asks DeepSeek to propose the next iteration_goal, iteration_instructions,
    and context_files. Then calls 'hauki set' with those values before 'hauki develop'.
    Removes the last manual step in the loop. Not a v1 blocker; capture for after
    Phase 6 ships.

### aiwb-spec-0003 {aiwb-spec-0003}
> type: spec
> description: "Deployment requirement: HTTPS or localhost only"
> version: v1
> doc: |
  OPFS, Service Workers, and SharedArrayBuffer only work in a secure context.
    Accessing the dev server via a plain-HTTP LAN IP (e.g. http://192.168.1.5:5173)
    disables navigator.storage and every OPFS call throws
    'Cannot read properties of undefined (reading getDirectory)'.
    Always access via:
      - http://localhost:5173 (dev, on this machine), or
      - an HTTPS tunnel (Cloudflare, ngrok, Caddy, Tailscale Funnel), or
      - HTTPS on a real host.
    No code change can work around this — it is a browser security policy.

## CHANGELOG {astwb-changelog-0001}
> description: "reverse-chronological.                            > format: - YYYY-MM-DD · author · NODE_ID · summary"
> entries: |
  test
  test
  test
  2026-12-22 · ai · 766bb1676cef · OPFS download feature shipped (files.tsx + styles.css via develop→accept)
  v1.0 SHIPPED. Full loop verified end-to-end: chat → AI authors sandbox → install dialog (view code) → install → enqueue → permission gate → approve → WASM/API compute → result → AI summarizes. Verified with: helloorld, file-indexer (3 files), csv-profiler (opfs:write gate), local-transcriber (126s MP3 → 34-segment Whisper tiny transcript fully local). All 4 success criteria in GOAL met.
  Phase 4omplete: AI Bridge end-to-end. Verified: chat → author sandbox → preview dialog → install → enqueTask → permission gate → user confirm (via chat 'approved' or Run button) → task runs → result reported. Advancing to Phase 5: Task Manager UI.
  Phase 4 round 3 + schema enrichment complete: chat → AI authors → guardrails validate → preview dialog → user approves → registry persists → sandbox runs. Verified end-to-end with hello-world: single tool call, clean manifest, valid ESM script, result { message: 'hello, world' }. Advancing to round 4: wire 11 stub handlers to real systems.
  Phase 4 round 1 + tools.ts fix complete. Actual exports: settings {getSetting, setSetting, getSettings, setSettings, clearSettings, DEFAULT_SETTINGS}; deepseek {chat}; tools {TOOLS(12), getTool, runTool, toOpenAITools}; bridge {runBridge}. Round 2: extend bridge for history + toolall reporting, create Chat UI, mount in App.tsx.
  Phase 3 fully complete: queue + executor + SW coordinator + checkpoint/resume + boot-time interrupt on reload. Natural flow verified: enqueue → run → reload → interrupted (instant) → retry → resumed with indexed:5.
  Phase 3 round 5b: diagnosis — natural reload-resume failed because 60s STALE_MS wasn't met by freshly-killed task. Boot sw:scan fires but sees fresh task and skips. Fix: markAllRunningInterrupted on app boot. Single-tab safe; multi-tab limitation noted for later.
  Phase 3 round 4 verified: checkpoint/resume works end-to-end. Fresh run: 5 files, 856ms. Kill mid-run: checkpoint { next: 4, indexed: [4 items] }. Resume: starts at 4, completes all 5, identical paths to fresh. Round 5 (task-0012): post sw:scan on app boot so plain reload triggers stale-task scan.
  Phase 3 round 3 complete: SW coordinator verified. sw:scan fires scan (verified), activate on fresh SW install fires scan (verified — 920f980f task transitioned running→interrupted after unregister+reload), stale claimed → pending (verified), BroadcastChannel task.enqueued → wakes clients, periodicsync registered (fires in installed PWA, deferred to Phase 6). Advancing to round 4: checkpoint/resume.
  Phase 3 round 2 complete: Executor Worker drives queue. Verified: enqueue → claimById → start → heartbeat → registry.get → getScript → buildContext → entryFn. Seed stub throws 'not implemented: <id>' — executor catches, marks failed, clears heartbeat. Both earlier bugs fixed (claimById for specific task; enqueue positional args). registry.get guards undefined id. Advancing to round 3 (SW coordinator).
  Phase 3 round 1 complete: queue.ts landed (276 lines, all 7 unit tests green incl. atomic concurrent claim via IDB transaction). TaskRecord extended with params/progress/checkpoint/interrupted status. IDB migrated to v2 with by-updated index (verified working). Removed duplicate claimNext from idb.ts. Advancing to round 2: Executor Worker.
  Phase 2 complete: manifest schema (zod, frozen Permission enum), registry (register/list/get/getScript/update/unregister/duplicate), Sandbox Explorer UI (install seeds/list/view/delete/duplicate), 3 seed manifests. Type conflict resolved via local-import + re-export. wicg-file-system-access types installed. Manual: install → view → reload → delete → reinstall → getScript all verified.
  Phase 1 complete: OPFS facade, mount, drawer. Verified end-to-end via HTTPS tunnel. Root cause of earlier error: insecure HTTP LAN access disabled navigator.storage.
  Phase 0 complete: skeleton boots, tsc clean, Comlink+Bus+SW smoke, ping visible in UI. Advancing to Phase 1.
