import type { SandboxManifest } from '../manifest';

export const fileIndexerManifest: SandboxManifest = {
  id: 'file-indexer',
  name: 'File Indexer',
  description:
    'Walks a directory in OPFS and produces a searchable index of file paths and sizes.',
  version: '0.1.0',
  permissions: ['opfs:read', 'opfs:write'],
  inputSchema: {
    type: 'object',
    properties: {
      root: { type: 'string', description: 'OPFS directory to index' },
    },
    required: ['root'],
  },
  entry: 'run',
};

export const fileIndexerScript = `// file-indexer — walks an OPFS directory, checkpoints between files.
// The 150ms delay per file is intentional so mid-run kill is testable;
// a real sandbox would not need it.
export async function run(ctx) {
  const root = ctx.params.root || 'local';
  const files = await ctx.fs.list(root);
  const start = ctx.resumeData?.next ?? 0;
  const indexed = Array.isArray(ctx.resumeData?.indexed)
    ? ctx.resumeData.indexed.slice()
    : [];
  for (let i = start; i < files.length; i++) {
    const f = files[i];
    indexed.push({ path: f.path ?? f.name ?? String(f), size: f.size ?? 0 });
    await ctx.checkpoint({ next: i + 1, indexed });
    if (ctx.progress) {
      await ctx.progress(Math.round(((i + 1) / files.length) * 100));
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return { ok: true, indexed: indexed.length, files: indexed };
}
`;