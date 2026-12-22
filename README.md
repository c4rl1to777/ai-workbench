# AI Workbench

Local-first AI workbench: chat with DeepSeek to author sandboxes, run
WASM compute locally, and manage durable tasks — all in the browser.
File bytes stay on-device; only chat + approved net:* endpoints leave.

## Quickstart

    npm install
    npm run dev
    # open http://localhost:5173 in a modern browser (Chrome/Edge/Firefox)

Set your DeepSeek API key:
- Via the Settings UI (if available) — or via devtools:
  const st = await import('/src/shared/settings.ts');
  await st.setSetting('apiKey', 'sk-...');
  await st.setSetting('model', 'deepseek-chat');
- API key is stored in IndexedDB (never localStorage)

## What it does

- Chat with DeepSeek; AI sees your environment via tools
- AI authors sandboxes (small ESM scripts) to extend capabilities
- User approves every install (see the code) and every run (see permissions)
- Sandboxes run in isolated Workers with declared capability permissions
- Tasks survive tab-close (IndexedDB queue + SW coordinator + checkpoint/resume)

## How it works

Three-layer architecture:
1. SPA (main thread): UI, AI Bridge, tool handlers
2. Executor Worker: runs sandbox scripts, enforces permissions
3. Service Worker: coordinates — stale task detection, wakeups

Storage:
- OPFS: file bytes (uploads, sandboxes, analysis outputs)
- IndexedDB: task queue, sandbox registry, settings, handles

## The 12 AI-bridge tools

listSandboxes, getSandbox, createSandbox, mountLocalFolder,
copyLocalToOPFS, listOPFSFiles, readOPFSFile, enqueueTask,
getTaskStatus, cancelTask, getActiveSandboxes, getRunningTasks.

## Permission model

Manifests declare required permissions. The install dialog shows the code
+ declared permissions. The run dialog gates on RISKY permissions
(opfs:write, local:write, net:fetch, net:transcribe, ai:complete) — user
must confirm before each task.

Safe (read-only) sandboxes auto-run. Risky ones show a Run button.

## Quick example

    You: "list all files in uploads"
    AI: calls listOPFSFiles → returns paths
    You: "transcribe uploads/sample.mp3 locally"
    AI: authors local-transcriber (net:fetch + opfs:read + opfs:write),
        uses ctx.audio.decode + transformers.js Whisper
    You: approve install dialog (view code)
    You: click Run on permission gate
    Task runs ~1-2 min (model download + inference)
    AI: reports the transcript

## See also

- docs/sandbox-authoring.md — manifest schema, script format, ctx API
- aiwb.plan.ast.md — full project plan, decisions, phases, lessons

## Known limitations (v1.0)

- Single-tab assumption (boot marks all running tasks as interrupted;
  two tabs conflict on task ownership)
- whisper-tiny.en accuracy is limited — larger models available via
  re-authoring the sandbox (whisper-base, whisper-small)
- periodicsync fires only in installed PWAs (Chrome/Edge)
