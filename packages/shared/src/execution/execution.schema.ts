import { z } from 'zod';

/**
 * Why a tool call didn't produce an upstream success. These are RESULTS, not
 * HTTP errors: the console returns them with 200 and the MCP server (S11)
 * turns them into `isError` tool results.
 */
export const executionErrorCodes = [
  'ARGS_INVALID',
  'TOOL_DISABLED',
  'TOOL_SCHEMA_INVALID',
  'TOOL_MISCONFIGURED',
  'SCOPE_INSUFFICIENT',
  'CONFIRMATION_REQUIRED',
  'NO_ENVIRONMENT',
  'ENVIRONMENT_NOT_ALLOWED',
  'CREDENTIAL_UNAVAILABLE',
  'UPSTREAM_AUTH_NOT_CONNECTED',
  'UPSTREAM_AUTH_UNAVAILABLE',
  'OUTBOUND_BLOCKED',
  'UPSTREAM_TIMEOUT',
  'UPSTREAM_UNREACHABLE',
  'UPSTREAM_UNAVAILABLE',
  'UPSTREAM_HTTP_ERROR',
  'RESPONSE_TOO_LARGE',
  'RATE_LIMITED',
  'POLICY_BLOCKED',
  'HOOK_INVALID',
  'HOOK_TIMEOUT',
] as const;
export type ExecutionErrorCode = (typeof executionErrorCodes)[number];

/** Default message and a hint for people (console) and agents (MCP). */
export const executionErrorCatalogue: Record<
  ExecutionErrorCode,
  { message: string; hint: string }
> = {
  ARGS_INVALID: {
    message: 'The arguments don’t match the tool’s input schema',
    hint: 'Fix the listed fields and try again.',
  },
  TOOL_DISABLED: {
    message: 'This tool is disabled',
    hint: 'Enable it on the tool page, or use another tool.',
  },
  TOOL_SCHEMA_INVALID: {
    message: 'The tool’s input schema can’t be used for validation',
    hint: 'Edit the tool’s schema, or re-import the spec.',
  },
  TOOL_MISCONFIGURED: {
    message: 'The tool can’t build a request from its definition',
    hint: 'Check the environment base URL and the tool’s request format.',
  },
  SCOPE_INSUFFICIENT: {
    message: 'This caller may not run tools that change data',
    hint: 'Give the API key the “Call tools that change data” capability.',
  },
  CONFIRMATION_REQUIRED: {
    message: 'This tool can change data and needs confirmation',
    hint: 'Confirm the call to run it.',
  },
  NO_ENVIRONMENT: {
    message: 'The project has no environment to call',
    hint: 'Add an environment with a base URL to the project.',
  },
  ENVIRONMENT_NOT_ALLOWED: {
    message: 'This caller may not use that environment',
    hint: 'Use the environment the API key is limited to.',
  },
  CREDENTIAL_UNAVAILABLE: {
    message: 'The credential for this call can’t be used',
    hint: 'Re-enter the credential’s secret on the Credentials tab.',
  },
  UPSTREAM_AUTH_NOT_CONNECTED: {
    message: 'The OAuth credential for this call isn’t connected',
    hint: 'Ask a workspace member to reconnect it on the project’s Credentials page. Retrying won’t help until then.',
  },
  UPSTREAM_AUTH_UNAVAILABLE: {
    message: 'The OAuth token endpoint is unavailable',
    hint: 'Try again shortly.',
  },
  OUTBOUND_BLOCKED: {
    message: 'The call was blocked by the outbound network policy',
    hint: 'Calls may only go to the project’s environment hosts on public addresses.',
  },
  UPSTREAM_TIMEOUT: {
    message: 'The API didn’t answer in time',
    hint: 'Try again, or raise the project’s request timeout.',
  },
  UPSTREAM_UNREACHABLE: {
    message: 'The API couldn’t be reached',
    hint: 'Check the environment base URL and that the API is up.',
  },
  UPSTREAM_UNAVAILABLE: {
    message: 'The API is failing; calls are paused briefly',
    hint: 'Wait a moment and try again.',
  },
  UPSTREAM_HTTP_ERROR: {
    message: 'The API returned an error',
    hint: 'Check the response below; the API rejected the request.',
  },
  RESPONSE_TOO_LARGE: {
    message: 'The API’s response is too large',
    hint: 'Ask for less data, for example with paging or filters.',
  },
  RATE_LIMITED: {
    message: 'Too many calls are running for this project',
    hint: 'Wait a moment, or raise the project’s concurrency limit.',
  },
  POLICY_BLOCKED: {
    message: 'A workspace policy blocks this call',
    hint: 'Don’t retry this call. Ask a workspace member if it should be allowed.',
  },
  HOOK_INVALID: {
    message: 'A hook on this tool can’t be applied',
    hint: 'Don’t retry. Ask a workspace member to fix the tool’s hooks.',
  },
  HOOK_TIMEOUT: {
    message: 'The tool’s hooks took too long',
    hint: 'Ask a workspace member to simplify the tool’s hooks. If the call changes data, check before retrying: it may have been made.',
  },
};

export const executeToolRequestSchema = z
  .object({
    args: z.record(z.string(), z.unknown()).default({}),
    environmentId: z.uuid().optional(),
    /** Set by the console after the person confirmed a call that changes data. */
    confirmed: z.boolean().optional(),
  })
  .strict();
export type ExecuteToolRequest = z.input<typeof executeToolRequestSchema>;

export const executionResultSchema = z.object({
  ok: z.boolean(),
  invocationId: z.uuid(),
  /** Parsed body: JSON value, text, or binary metadata. `null` when empty. */
  output: z.unknown().optional(),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
  error: z
    .object({
      code: z.enum(executionErrorCodes),
      message: z.string(),
      details: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  http: z.object({ status: z.number().int(), durationMs: z.number().int() }).optional(),
  /** What was sent, with credentials replaced by •••. */
  request: z
    .object({
      method: z.string(),
      url: z.string(),
      headers: z.record(z.string(), z.string()),
      body: z.string().optional(),
    })
    .optional(),
  environment: z.object({ id: z.uuid(), name: z.string() }).optional(),
  /** Hooks (S14) that ran on the call, in order. */
  appliedHooks: z.array(z.string()).optional(),
  durationMs: z.number().int(),
});
export type ExecutionResult = z.infer<typeof executionResultSchema>;
