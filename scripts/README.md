# Sandbox API test runner

`node scripts/test-sandbox-api.mjs` (add `--verbose` for per-check output).

Covers the iteration-focus items:

1. `fs.stat` + `fs.readRange` on the executor context (gated by `opfs:read`).
2. Response-returning contract (`{ status, headers, body }` / `Response`-like /
   string / `Uint8Array` / `ReadableStream`) + MIME table.
3. Service Worker bridge: `/sandbox/<id>/` default prefix, custom prefixes,
   `sandbox:fetch` → `sandbox:response` / `sandbox:error`, prefix persistence.
4. Warm instances: `warmCache` keyed by `(sandboxId, version)`, `evictWarm`,
   `evictAllWarm`, `warmCount`.
5. Scoped writes: `opfs:write:local/uploads` form, enforced in `buildContext`
   via `hasPermission(permissions, base, path)`.

The runner is pure Node (no browser, no TS toolchain): it reads the source
files, extracts the pure helpers (`parsePermission`, `hasPermission`,
`mimeForPath`, `normalizeResponse`, `parseSandboxRoute`, range clamping) and
exercises them directly, plus asserts the wiring in `executor.ts`,
`main.tsx`, `sw.js`, `tools.ts`, `chat.tsx`, `sandbox-preview.tsx`, and
`manifest.ts`.

## Next-round feedback

If a check fails, the failure line names the file + symbol. Typical fixes:

- `parseSandboxRoute` mismatch → check `registeredPrefixes` normalization
  (trailing slash) and the `SANDBOX_PREFIX` fallback.
- `normalizeResponse` mismatch → check the default `content-type` fallbacks
  (both the `Response`-like branch and the plain-object branch must set
  `application/octet-stream` when no header is provided).
- `hasPermission` mismatch → check scope normalization (leading `/` stripped
  on both path and scope) and the `norm === scope || norm.startsWith(scope + '/')`
  boundary (must NOT match `localx` for scope `local`).
- `readRange` clamp mismatch → check `e < s → e = s` and `NaN` handling
  (`Number.isFinite` fallbacks to `0` / `size`).
- `warmCount` missing → add `warmCount(): Promise<number>` to `ExecutorApi`
  and the `api` object.
- `runEntry` writing to the task store → synthetic task ids start with
  `entry-`; `progress`/`log`/`checkpoint` must early-return for them.
- `body: '[stream]'` missing → `queue.finish` JSON-serializes the response;
  a `ReadableStream` body must be replaced with a marker before persisting.