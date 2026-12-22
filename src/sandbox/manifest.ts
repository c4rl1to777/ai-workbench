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

// Path-scoped permission form: e.g. "opfs:write:local/uploads" or "opfs:read:local".
// The base capability is the first two colon-separated segments; the remainder
// is a path prefix that the capability is restricted to.
export const ScopedPermissionSchema = z
  .string()
  .min(1)
  .refine(
    (v) => {
      const parts = v.split(':');
      if (parts.length < 2) return false;
      const base = `${parts[0]}:${parts[1]}`;
      return (PERMISSIONS as readonly string[]).includes(base);
    },
    { message: 'permission must be a known capability or capability:path' },
  );

export const AnyPermissionSchema = z.union([
  PermissionSchema,
  ScopedPermissionSchema,
]);

export type ScopedPermission = z.infer<typeof ScopedPermissionSchema>;

export interface ParsedPermission {
  base: Permission;
  scope: string | null;
}

export function parsePermission(perm: string): ParsedPermission {
  const parts = perm.split(':');
  const base = `${parts[0]}:${parts[1]}` as Permission;
  const scope = parts.length > 2 ? parts.slice(2).join(':') : null;
  return { base, scope };
}

export function hasPermission(
  permissions: readonly string[],
  base: Permission,
  path?: string,
): boolean {
  for (const p of permissions) {
    const parsed = parsePermission(p);
    if (parsed.base !== base) continue;
    if (parsed.scope === null) return true;
    if (path === undefined) continue;
    const norm = path.replace(/^\/+/, '');
    const scope = parsed.scope.replace(/^\/+/, '');
    if (norm === scope || norm.startsWith(scope + '/')) return true;
  }
  return false;
}

export function isScopedPermission(perm: string): boolean {
  return parsePermission(perm).scope !== null;
}

export function permissionScope(perm: string): string | null {
  return parsePermission(perm).scope;
}

export const SandboxManifestSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  version: z.string().min(1),
  permissions: z.array(AnyPermissionSchema),
  inputSchema: z.record(z.string(), z.unknown()),
  entry: z.string().min(1),
  // Optional: path prefixes this sandbox serves via the SW bridge.
  // e.g. ["/sandbox/my-sandbox/", "/app/"]
  routes: z.array(z.string()).optional(),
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