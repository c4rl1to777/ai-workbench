# Sandbox Authoring Guide

A sandbox is a small ESM module that extends the AI's capabilities.

## Manifest

```json
{
  "id": "my-sandbox",
  "name": "My Sandbox",
  "description": "What it does",
  "version": "0.1.0",
  "entry": "run",
  "permissions": ["opfs:read", "opfs:write"],
  "inputSchema": {
    "type": "object",
    "properties": { "path": { "type": "string" } },
    "required": ["path"]
  }
}
```

Permission enum (frozen):
opfs:read, opfs:write, local:read, local:write,
net:fetch, net:transcribe, ai:complete

Script format

Scripts are ES modules (no CommonJS). Top-level return is a SyntaxError.

```js
export async function run(ctx, params) {
  const files = await ctx.fs.list(params.path);
  return { count: files.length, files };
}
```

Entry function is named by manifest.entry (default "run").

ctx capability API

ctx.fs.read(path)          → Promise<string>       (TEXT only)
ctx.fs.readBinary(path)    → Promise<Uint8Array>   (binary: mp3, wav, png, pdf)
ctx.fs.write(path, data)   → Promise<void>         (string OR Uint8Array)
ctx.fs.list(path)          → Promise<Array<{ name, path, size }>>

ctx.fetch(url, init)       → Promise<Response>     (needs net:fetch or net:transcribe)
ctx.audio.decode(bytes, { sampleRate? })           → Promise<{ samples: Float32Array, sampleRate, durationSec }>

ctx.progress(pct)          → Promise<void>         (0-100, updates task.progress)
ctx.log(line)              → Promise<void>         (appends to task.logs)
ctx.checkpoint(data)       → Promise<void>         (persists; ctx.resumeData carries it on retry)

ctx.params                 → the params object from enqueueTask
ctx.resumeData             → last checkpoint (or null)

Permission gating

Every capability checks permissions declared in the manifest. Undeclared
capability access throws permission denied: <cap>.

Install-time: user sees manifest + full script source in a dialog.
Run-time: if the sandbox declares any risky permission (opfs:write,
local:write, net:fetch, net:transcribe, ai:complete), user clicks Run.

Example: hello-world

```js
export async function run(ctx, params) {
  const name = params && params.name ? params.name : "world";
  return { message: `hello, ${name}!` };
}
```

Manifest: { permissions: ["opfs:read"], ... } — opfs:read is the minimum
required (schema requires at least one capability declaration).

Example: file-indexer

```js
export async function run(ctx, params) {
  const files = await ctx.fs.list(params.root || "uploads");
  const indexed = [];
  for (let i = 0; i < files.length; i++) {
    indexed.push({ path: files[i].path, size: files[i].size });
    await ctx.checkpoint({ next: i + 1, indexed });
    await ctx.progress(Math.round(((i + 1) / files.length) * 100));
  }
  return { ok: true, indexed: indexed.length, files: indexed };
}
```

WASM libraries

Loading external libraries (transformers.js etc.) via CDN + blob import
is fragile: sub-imports can't resolve from blob URLs, UMD wrappers
require eval/new Function (guardrails reject those). Prefer:

1. First-class ctx capabilities: ctx.audio.decode for audio,
   ctx.fetch for HTTP
2. ESM-only libraries on CDN that don't have sub-imports
3. If you must load a WASM lib, cache it in OPFS once via ctx.fetch →
   ctx.fs.write, then load from OPFS on subsequent runs

Common errors

permission denied: <cap>     → manifest missing that permission
Illegal return statement     → top-level return (must be inside export fn)
sandbox manifest not found   → enqueueTask id doesn't match registry
script not found             → registry.getScript returned null
