import type { SandboxManifest } from '../manifest';

export const transcriberManifest: SandboxManifest = {
  id: 'transcriber',
  name: 'Transcriber',
  description:
    'Transcribes an audio file from OPFS into text using the transcription backend.',
  version: '0.1.0',
  permissions: ['opfs:read', 'opfs:write', 'net:transcribe'],
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'OPFS path to the audio file' },
      language: { type: 'string', description: 'BCP-47 language tag' },
    },
    required: ['path'],
  },
  entry: 'run',
};

export const transcriberScript = `// transcriber stub — real logic lands in Phase 3/4
export async function run(input) {
  throw new Error('not implemented: transcriber');
}
`;