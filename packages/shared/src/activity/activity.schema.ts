import { z } from 'zod';
import { paginationQuerySchema } from '../common/pagination';
import { executionErrorCodes } from '../execution/execution.schema';

export const invocationCallers = ['MCP', 'CONSOLE', 'EVAL'] as const;
export type InvocationCallerValue = (typeof invocationCallers)[number];

/** Filters shared by the list and the export. */
export const activityFilterSchema = z
  .object({
    projectSlug: z.string().trim().min(1).max(64).optional(),
    toolId: z.uuid().optional(),
    apiKeyId: z.uuid().optional(),
    status: z.enum(['ok', 'error']).optional(),
    errorCode: z.enum(executionErrorCodes).optional(),
    caller: z.enum(invocationCallers).optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();
export type ActivityFilter = z.infer<typeof activityFilterSchema>;

export const activityQuerySchema = activityFilterSchema.extend(
  paginationQuerySchema.shape,
);
export type ActivityQuery = z.infer<typeof activityQuerySchema>;

export const MAX_EXPORT_ROWS = 10_000;
export const activityExportQuerySchema = activityFilterSchema.extend({
  format: z.enum(['csv', 'json']).default('csv'),
});
export type ActivityExportQuery = z.infer<typeof activityExportQuerySchema>;

export const activityItemSchema = z.object({
  id: z.uuid(),
  createdAt: z.string(),
  project: z.object({ id: z.uuid(), slug: z.string(), name: z.string() }),
  toolId: z.uuid().nullable(),
  toolName: z.string(),
  caller: z.enum(invocationCallers),
  apiKey: z.object({ id: z.uuid(), name: z.string().nullable() }).nullable(),
  userId: z.uuid().nullable(),
  environmentName: z.string().nullable(),
  ok: z.boolean(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  httpStatus: z.number().int().nullable(),
  durationMs: z.number().int(),
  upstreamMs: z.number().int().nullable(),
  requestId: z.string().nullable(),
  /** Hooks (S14) that ran on the call, in order. */
  appliedHooks: z.array(z.string()).default([]),
});
export type ActivityItem = z.infer<typeof activityItemSchema>;

/**
 * Why payloads are (not) in a detail: `hidden` = your role can't see them,
 * `not-logged` = the project doesn't store payloads (or none were stored),
 * `unavailable` = stored encrypted and can't be decrypted now.
 */
export const payloadStates = ['shown', 'hidden', 'not-logged', 'unavailable'] as const;
export type PayloadState = (typeof payloadStates)[number];

export const activityDetailSchema = activityItemSchema.extend({
  payloads: z.enum(payloadStates),
  input: z.unknown().optional(),
  output: z.unknown().optional(),
  inputTruncated: z.boolean(),
  outputTruncated: z.boolean(),
});
export type ActivityDetail = z.infer<typeof activityDetailSchema>;

export const activityStatsQuerySchema = z
  .object({
    projectSlug: z.string().trim().min(1).max(64).optional(),
    range: z.enum(['7d', '30d']).default('7d'),
  })
  .strict();
export type ActivityStatsQuery = z.infer<typeof activityStatsQuerySchema>;

export const activityStatsSchema = z.object({
  range: z.enum(['7d', '30d']),
  totals: z.object({
    calls: z.number().int(),
    errors: z.number().int(),
    errorRate: z.number(),
    p50Ms: z.number().nullable(),
    p95Ms: z.number().nullable(),
  }),
  perDay: z.array(
    z.object({ day: z.string(), calls: z.number().int(), errors: z.number().int() }),
  ),
  topTools: z.array(
    z.object({
      toolId: z.uuid().nullable(),
      toolName: z.string(),
      calls: z.number().int(),
      errors: z.number().int(),
    }),
  ),
});
export type ActivityStats = z.infer<typeof activityStatsSchema>;
