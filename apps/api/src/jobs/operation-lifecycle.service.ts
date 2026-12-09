import { Injectable } from '@nestjs/common';
import { type Operation, type OperationStatus, Prisma } from '@specagentify/database';
import { PrismaService } from '../prisma/prisma.service';
import type { ClassifiedError } from './errors';
import { type JobTx, type MessageTarget, OutboxService } from './outbox.service';

export const TERMINAL_STATUSES: readonly OperationStatus[] = [
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
];

export type LifecycleTarget = MessageTarget & Pick<Operation, 'startedAt'>;

/**
 * Conditional state transitions shared by the runner, the reaper and the
 * Operations API. Every write matches on `status` AND `attempt`, so a stale
 * actor (an old message, a lost worker, a racing request) changes nothing and
 * gets `false` back.
 */
@Injectable()
export class OperationLifecycleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
  ) {}

  /** Back to QUEUED as the next attempt, with a delayed message. */
  async scheduleRetry(
    target: LifecycleTarget,
    from: OperationStatus,
    delayMs: number,
    error: ClassifiedError,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.operation.updateMany({
        where: {
          id: target.id,
          workspaceId: target.workspaceId,
          status: from,
          attempt: target.attempt,
        },
        data: {
          status: 'QUEUED',
          attempt: target.attempt + 1,
          heartbeatAt: null,
          errorCode: error.code,
          errorMessage: error.message,
        },
      });
      if (count === 0) return false;
      await this.outbox.writeMessage(
        tx,
        { ...target, attempt: target.attempt + 1 },
        new Date(Date.now() + delayMs),
      );
      return true;
    });
  }

  /** FAILED; `deadLetter` marks exhausted retries (only admins can requeue those). */
  async fail(
    target: LifecycleTarget,
    from: OperationStatus,
    error: ClassifiedError,
    deadLetter: boolean,
  ): Promise<boolean> {
    const now = new Date();
    const { count } = await this.prisma.operation.updateMany({
      where: {
        id: target.id,
        workspaceId: target.workspaceId,
        status: from,
        attempt: target.attempt,
      },
      data: {
        status: 'FAILED',
        errorCode: error.code,
        errorMessage: error.message,
        heartbeatAt: null,
        finishedAt: now,
        durationMs: durationSince(target.startedAt, now),
        deadLetteredAt: deadLetter ? now : null,
      },
    });
    return count > 0;
  }

  /**
   * Operator retry/requeue of a FAILED operation: a fresh attempt with
   * cleared errors, enqueued in the caller's transaction.
   */
  async restart(
    tx: JobTx,
    target: MessageTarget,
    where: { deadLettered: boolean },
  ): Promise<boolean> {
    const { count } = await tx.operation.updateMany({
      where: {
        id: target.id,
        workspaceId: target.workspaceId,
        status: 'FAILED',
        attempt: target.attempt,
        deadLetteredAt: where.deadLettered ? { not: null } : null,
      },
      data: {
        status: 'QUEUED',
        attempt: target.attempt + 1,
        cancelRequested: false,
        deadLetteredAt: null,
        errorCode: null,
        errorMessage: null,
        output: Prisma.DbNull,
        progress: Prisma.DbNull,
        startedAt: null,
        heartbeatAt: null,
        finishedAt: null,
        durationMs: null,
        queuedAt: new Date(),
      },
    });
    if (count === 0) return false;
    await this.outbox.writeMessage(tx, { ...target, attempt: target.attempt + 1 });
    return true;
  }
}

export function durationSince(startedAt: Date | null, now: Date): number | null {
  return startedAt ? Math.max(0, now.getTime() - startedAt.getTime()) : null;
}
