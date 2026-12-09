import type { OperationType } from '@specagentify/database';
import { z } from 'zod';
import { JOB_QUEUES, type JobQueue } from '../messaging/topology';

/**
 * A versioned job: its queue, ledger type, retry budget and the Zod schema of
 * its input. The input is stored on `Operation.input` (≤ 16 KB) and validated
 * on enqueue and again before the handler runs. Messages only carry refs
 * (`jobEnvelopeSchema`), never the input itself (04 §2).
 */
export interface JobContract<Input extends z.ZodType = z.ZodType> {
  /** `<queue>.<name>.v<n>`, e.g. `import.openapi.v1`. Never reuse a name. */
  readonly type: string;
  readonly queue: JobQueue;
  readonly operationType: OperationType;
  readonly input: Input;
  /** Attempts including the first. */
  readonly maxAttempts: number;
}

const JOB_TYPE_PATTERN = /^([a-z]+)\.[a-z][a-z0-9-]*\.v[1-9][0-9]*$/;

export const DEFAULT_MAX_ATTEMPTS = 3;

export function defineJob<Input extends z.ZodType>(definition: {
  type: string;
  operationType: OperationType;
  input: Input;
  maxAttempts?: number;
}): JobContract<Input> {
  return {
    ...definition,
    queue: queueForJobType(definition.type),
    maxAttempts: definition.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
  };
}

/** The queue is the job name's first segment. */
export function queueForJobType(type: string): JobQueue {
  const queue = JOB_TYPE_PATTERN.exec(type)?.[1];
  if (!queue || !(JOB_QUEUES as readonly string[]).includes(queue)) {
    throw new Error(
      `Invalid job type "${type}": expected <queue>.<name>.v<n> with queue one of ${JOB_QUEUES.join(', ')}`,
    );
  }
  return queue as JobQueue;
}

/** The whole message body: references only. */
export const jobEnvelopeSchema = z
  .object({
    operationId: z.uuid(),
    workspaceId: z.uuid(),
    attempt: z.number().int().positive(),
  })
  .strict();

export type JobEnvelope = z.infer<typeof jobEnvelopeSchema>;

export const MAX_JSON_BYTES = 16 * 1024;

/** UTF-8 size of a value as JSON; `undefined`/`null` count as 0. */
export function jsonByteLength(value: unknown): number {
  if (value === undefined || value === null) return 0;
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}
