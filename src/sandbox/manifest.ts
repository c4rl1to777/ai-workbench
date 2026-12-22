import { z } from 'zod';

export const PERMISSIONS = [
  'opfs:read',
  'opfs:write',
  'local:read',
  'local:write',
  'net:fetch',
  'net:transcribe',
  'ai:complete',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const PermissionSchema = z.enum(PERMISSIONS);

export const SandboxManifestSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  version: z.string().min(1),
  permissions: z.array(PermissionSchema),
  inputSchema: z.record(z.string(), z.unknown()),
  entry: z.string().min(1),
});

export type SandboxManifest = z.infer<typeof SandboxManifestSchema>;

export function parseManifest(input: unknown): SandboxManifest {
  return SandboxManifestSchema.parse(input);
}

export function safeParseManifest(
  input: unknown,
): { ok: true; manifest: SandboxManifest } | { ok: false; error: string } {
  const res = SandboxManifestSchema.safeParse(input);
  if (res.success) {
    return { ok: true, manifest: res.data };
  }
  return { ok: false, error: res.error.message };
}