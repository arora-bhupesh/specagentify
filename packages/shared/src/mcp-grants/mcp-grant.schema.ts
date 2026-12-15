import { z } from 'zod';
import type { ApiKeyCapability } from '../api-keys/api-key.schema';

/**
 * OAuth grants for MCP clients (S19). A person approves a client on our
 * consent screen; the grant decides what its tokens reach: one project,
 * optionally one toolset, read-only or read/write.
 */
export const mcpGrantAccessLevels = ['read', 'write'] as const;
export type McpGrantAccess = (typeof mcpGrantAccessLevels)[number];

export const mcpGrantAccessLabels: Record<McpGrantAccess, string> = {
  read: 'Read only',
  write: 'Read and write',
};

/** The capabilities each access level stands for (same names as API keys). */
export function capabilitiesFor(access: McpGrantAccess): ApiKeyCapability[] {
  return access === 'write'
    ? ['mcp:tools:list', 'mcp:tools:call:read', 'mcp:tools:call:write']
    : ['mcp:tools:list', 'mcp:tools:call:read'];
}

export function accessOf(capabilities: readonly string[]): McpGrantAccess {
  return capabilities.includes('mcp:tools:call:write') ? 'write' : 'read';
}

/** Names come from the client's registration: strip control characters, cap length. */
const clientNameSchema = z
  .string()
  .max(2_000)
  .transform((name) =>
    [...name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim()].slice(0, 200).join(''),
  )
  .pipe(z.string().min(1));

export const createMcpGrantSchema = z
  .object({
    clientId: z
      .string()
      .min(1)
      .max(255)
      .regex(/^[\x21-\x7e]+$/, 'Unexpected client id'),
    clientName: clientNameSchema,
    projectId: z.uuid(),
    /** Omitted = every tool of the project. */
    toolsetId: z.uuid().nullable().optional(),
    access: z.enum(mcpGrantAccessLevels),
  })
  .strict();

export type CreateMcpGrantInput = z.input<typeof createMcpGrantSchema>;

export const mcpGrantSchema = z.object({
  id: z.uuid(),
  clientId: z.string(),
  clientName: z.string(),
  user: z.object({ id: z.uuid(), email: z.string().nullable() }),
  project: z.object({ id: z.uuid(), slug: z.string(), name: z.string() }),
  toolset: z.object({ id: z.uuid(), slug: z.string(), name: z.string() }).nullable(),
  access: z.enum(mcpGrantAccessLevels),
  lastUsedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});

export type McpGrant = z.infer<typeof mcpGrantSchema>;
