import { chat, type ChatMessage } from './deepseek';
import { runTool, toOpenAITools } from './tools';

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

Valid example:

  export async function run(ctx, params) {
    const files = await ctx.fs.list(params.root || 'local');
    return { ok: true, fileCount: files.length };
  }

## getSandbox returns the script
getSandbox includes the sandbox's script source (truncated to ~4KB). Use
this to inspect what will actually run before enqueueing a task. If a
sandbox previously failed with an error, look at the script via getSandbox
before retrying — you may need to author a new version rather than just
re-enqueue the failing one.

## createSandbox confirmation
When createSandbox returns { ok: true, data: { requiresConfirmation: true, ... } },
that means the UI is showing a confirmation dialog — the user will approve
or reject. Do NOT retry createSandbox. Do NOT call it again for the same
sandbox. Wait for the user's next message (which will say installed or
rejected). Treat requiresConfirmation: true as a SUCCESS response.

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

export async function runBridge(
  userPrompt: string,
  opts: BridgeOptions = {},
): Promise<BridgeResult> {
  const maxIterations = opts.maxIterations ?? 8;
  const messages: ChatMessage[] = [
    { role: 'system', content: opts.systemPrompt ?? DEFAULT_SYSTEM },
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

    const result = await chat({
      messages,
      tools: toOpenAITools(),
      signal: opts.signal,
      onDelta: opts.onDelta,
    });

    if (result.content) {
      finalContent = result.content;
    }

    if (result.toolCalls.length === 0) {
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

      opts.onToolCall?.(call.name, parsedArgs);
      const toolResult = await runTool(call.name, parsedArgs);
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