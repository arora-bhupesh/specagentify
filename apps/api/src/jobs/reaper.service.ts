import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { ClassifiedError } from './errors';
import { JobRunner } from './job-runner.service';
import { JOBS_TIMINGS, type JobsTimings } from './jobs-timings';
import {
  type LifecycleTarget,
  OperationLifecycleService,
} from './operation-lifecycle.service';

const BATCH = 100;

/**
 * AI runs take minutes each, so one can wait behind others for hours without
 * being lost. Its message gets this many times longer.
 */
const SLOW_QUEUE_FACTOR = 12;

const WORKER_LOST: ClassifiedError = {
  retryable: true,
  code: 'WORKER_LOST',
  message: 'The worker running this job stopped responding; it was restarted.',
};

const MESSAGE_LOST: ClassifiedError = {
  retryable: true,
  code: 'MESSAGE_LOST',
  message: 'The job was not picked up in time; it was queued again.',
};

export interface ReapResult {
  restarted: number;
  failed: number;
}

/**
 * Recovers operations whose message or worker is gone — the cases broker
 * delivery alone can't fix:
 *
 * - RUNNING with a stale heartbeat (worker crashed or hung) → next attempt
 * - QUEUED whose message was sent long ago and never picked up (queue
 *   deleted, best-effort dead-lettering dropped it) → next attempt
 *
 * Either way the old message becomes stale (attempt mismatch) and is skipped
 * if it ever arrives. Out of attempts → FAILED and dead-lettered.
 *
 * Selection is cross-tenant raw SQL (the tenant guard deliberately covers
 * model queries only); every update is scoped to the row's workspace.
 */
@Injectable()
export class ReaperService {
  private readonly logger = new Logger(ReaperService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly lifecycle: OperationLifecycleService,
    private readonly runner: JobRunner,
    @Inject(JOBS_TIMINGS) private readonly timings: JobsTimings,
  ) {}

  async reap(): Promise<ReapResult> {
    const result: ReapResult = { restarted: 0, failed: 0 };
    const stale = await this.prisma.$queryRaw<LifecycleTarget[]>`
      SELECT "id", "workspaceId", "jobType", "attempt", "startedAt"
      FROM "Operation"
      WHERE "status" = 'RUNNING'
        AND "heartbeatAt" < timezone('UTC', now()) - ${this.timings.leaseMs}::int * interval '1 millisecond'
      ORDER BY "heartbeatAt"
      LIMIT ${BATCH}`;
    for (const target of stale)
      await this.recover(target, 'RUNNING', WORKER_LOST, result);

    const lost = await this.prisma.$queryRaw<LifecycleTarget[]>`
      SELECT o."id", o."workspaceId", o."jobType", o."attempt", o."startedAt"
      FROM "Operation" o
      WHERE o."status" = 'QUEUED'
        AND NOT EXISTS (
          SELECT 1 FROM "OutboxMessage" m
          WHERE m."operationId" = o."id"
            AND (m."sentAt" IS NULL
              OR m."sentAt" > timezone('UTC', now()) - ${this.timings.lostQueuedMs}::int * interval '1 millisecond'
                * (CASE WHEN o."type" IN ('SCHEMA_ENRICHMENT', 'EVAL_RUN') THEN ${SLOW_QUEUE_FACTOR}::int ELSE 1 END))
        )
      ORDER BY o."queuedAt"
      LIMIT ${BATCH}`;
    for (const target of lost)
      await this.recover(target, 'QUEUED', MESSAGE_LOST, result);

    if (result.restarted + result.failed > 0) {
      this.logger.warn(
        `Reaper restarted ${result.restarted} and failed ${result.failed} stuck operation(s)`,
      );
    }
    return result;
  }

  private async recover(
    target: LifecycleTarget,
    from: 'RUNNING' | 'QUEUED',
    reason: ClassifiedError,
    result: ReapResult,
  ): Promise<void> {
    if (target.attempt >= this.runner.maxAttemptsFor(target.jobType)) {
      if (await this.lifecycle.fail(target, from, reason, true)) result.failed++;
    } else if (await this.lifecycle.scheduleRetry(target, from, 0, reason)) {
      result.restarted++;
    }
  }
}
