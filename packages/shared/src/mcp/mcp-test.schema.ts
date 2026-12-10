import { z } from 'zod';

/** `POST /projects/:slug/mcp/test`: the key travels in the body, never the URL. */
export const mcpConnectionTestSchema = z
  .object({
    apiKey: z.string().trim().min(1, 'Paste an API key').max(256),
    /** Test the toolset endpoint instead of the project's (S20). */
    toolsetSlug: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

export type McpConnectionTestInput = z.input<typeof mcpConnectionTestSchema>;

export const mcpConnectionTestFailures = [
  /** Malformed, unknown or wrong secret. */
  'KEY_INVALID',
  'KEY_REVOKED',
  'KEY_EXPIRED',
  /** Its creator lost access, or none of its projects are live. */
  'KEY_UNUSABLE',
  /** The key doesn't cover this project (or belongs to another workspace). */
  'KEY_NOT_FOR_PROJECT',
  /** The key is limited to other toolsets of this project. */
  'KEY_NOT_FOR_TOOLSET',
  /** The key can't list tools. */
  'MISSING_CAPABILITY',
  /** The MCP endpoint didn't answer. */
  'UNREACHABLE',
  /** It answered, but not like a working MCP server. */
  'PROTOCOL_ERROR',
] as const;

export type McpConnectionTestFailure = (typeof mcpConnectionTestFailures)[number];

export const mcpConnectionTestResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    toolCount: z.number().int().nonnegative(),
    serverName: z.string(),
    protocolVersion: z.string(),
    durationMs: z.number().int().nonnegative(),
  }),
  z.object({
    ok: z.literal(false),
    code: z.enum(mcpConnectionTestFailures),
    message: z.string(),
  }),
]);

export type McpConnectionTestResult = z.infer<typeof mcpConnectionTestResultSchema>;
