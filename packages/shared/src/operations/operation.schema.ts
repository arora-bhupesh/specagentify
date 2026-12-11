import { z } from 'zod';
import { paginationQuerySchema } from '../common/pagination';

/** Mirrors the `OperationType` enum in the database. */
export const operationTypes = [
  'OPENAPI_IMPORT',
  'SCHEMA_ENRICHMENT',
  'OAUTH_REFRESH',
  'RETENTION_SWEEP',
  'SECRET_ROTATION',
  'EVAL_RUN',
  'EMAIL_DELIVERY',
] as const;

export type OperationType = (typeof operationTypes)[number];

export const operationStatuses = [
  'QUEUED',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
] as const;

export type OperationStatus = (typeof operationStatuses)[number];

/** UI copy; no internal job names. */
export const operationTypeLabels: Record<OperationType, string> = {
  OPENAPI_IMPORT: 'OpenAPI import',
  SCHEMA_ENRICHMENT: 'AI enrichment',
  OAUTH_REFRESH: 'OAuth token refresh',
  RETENTION_SWEEP: 'Retention clean-up',
  SECRET_ROTATION: 'Secret rotation',
  EVAL_RUN: 'Tool evaluation',
  EMAIL_DELIVERY: 'Email',
};

export const operationStatusLabels: Record<OperationStatus, string> = {
  QUEUED: 'Queued',
  RUNNING: 'Running',
  SUCCEEDED: 'Succeeded',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
};

/** Still in progress: clients poll while any operation is active. */
export function isOperationActive(status: OperationStatus): boolean {
  return status === 'QUEUED' || status === 'RUNNING';
}

export const operationProgressSchema = z.object({
  done: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});

export type OperationProgress = z.infer<typeof operationProgressSchema>;

export const operationSchema = z.object({
  id: z.uuid(),
  type: z.enum(operationTypes),
  status: z.enum(operationStatuses),
  summary: z.string().nullable(),
  projectId: z.uuid().nullable(),
  /** Null when the operation has no project or the project was deleted. */
  projectSlug: z.string().nullable(),
  parentId: z.uuid().nullable(),
  progress: operationProgressSchema.nullable(),
  /** Current attempt, starting at 1. */
  attempt: z.number().int().positive(),
  cancelRequested: z.boolean(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  toolCount: z.number().int().nullable(),
  promptTokens: z.number().int().nullable(),
  completionTokens: z.number().int().nullable(),
  costMicroUsd: z.number().int().nullable(),
  durationMs: z.number().int().nullable(),
  createdById: z.uuid().nullable(),
  queuedAt: z.iso.datetime(),
  startedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
  /** Set when retries ran out; only owners and admins can requeue it. */
  deadLetteredAt: z.iso.datetime().nullable(),
});

export type Operation = z.infer<typeof operationSchema>;

export const operationDetailSchema = operationSchema.extend({
  input: z.unknown().nullable(),
  output: z.unknown().nullable(),
  children: z.array(operationSchema),
});

export type OperationDetail = z.infer<typeof operationDetailSchema>;

export const operationListQuerySchema = paginationQuerySchema.extend({
  projectSlug: z.string().trim().min(1).max(40).optional(),
  type: z.enum(operationTypes).optional(),
  status: z.enum(operationStatuses).optional(),
  /** `true`: only dead-lettered operations. */
  deadLettered: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});

export type OperationListQuery = z.input<typeof operationListQuerySchema>;
