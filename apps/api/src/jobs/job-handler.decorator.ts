import { SetMetadata } from '@nestjs/common';
import type { Operation } from '@specagentify/database';
import type { z } from 'zod';
import type { JobContract } from './job-contract';
import type { JobTx } from './outbox.service';

export const JOB_HANDLER_METADATA = 'specagentify:job-handler';

export interface JobContext<Input = unknown> {
  /** Snapshot taken when this attempt started. */
  readonly operation: Operation;
  /** `Operation.input`, parsed with the contract's schema. */
  readonly input: Input;
  readonly attempt: number;
  readonly correlationId?: string;
  /** Drives the progress bar in the Operations UI. */
  setProgress(done: number, total: number): Promise<void>;
  /** Cooperative cancel: call between steps; throws when a user cancelled. */
  throwIfCancelled(): Promise<void>;
  /**
   * Runs `fn` at most once per operation and `step`, across retries and
   * redeliveries, in one transaction with the marker. Use it for
   * non-idempotent database effects. Returns `undefined` when already done.
   */
  once<T>(
    step: string,
    fn: (tx: JobTx) => Promise<T>,
    options?: { timeoutMs?: number },
  ): Promise<T | undefined>;
}

/**
 * A job implementation. Return a small stats object (≤ 16 KB): it becomes
 * `Operation.output`. Throw `RetryableJobError` / `NonRetryableJobError` to
 * steer retries; anything else is retried as an unexpected error.
 */
export interface JobHandlerInstance<Input = unknown> {
  run(ctx: JobContext<Input>): Promise<unknown>;
}

/** Marks a provider as the handler for `contract` (discovered by the worker). */
export const JobHandler = <Input extends z.ZodType>(
  contract: JobContract<Input>,
): ClassDecorator => SetMetadata(JOB_HANDLER_METADATA, contract);
