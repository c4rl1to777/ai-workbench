import type { SandboxManifest } from '../manifest';

export const textSummarizerManifest: SandboxManifest = {
  id: 'text-summarizer',
  name: 'Text Summarizer',
  description:
    'Summarizes a text document using the configured AI completion backend.',
  version: '0.1.0',
  permissions: ['opfs:read', 'ai:complete'],
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'OPFS path to the text file' },
      maxWords: { type: 'number', description: 'Target summary length' },
    },
    required: ['path'],
  },
  entry: 'run',
};

export const textSummarizerScript = `// text-summarizer stub — real logic lands in Phase 3/4
export async function run(input) {
  throw new Error('not implemented: text-summarizer');
}
`;