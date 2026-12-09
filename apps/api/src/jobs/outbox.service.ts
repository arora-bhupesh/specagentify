import { Injectable } from '@nestjs/common';
import { context, propagation } from '@opentelemetry/api';
import type { Operation, Prisma } from '@specagentify/database';
import type { z } from 'zod';
import { AppException } from '../common/errors/app-exception';
import { RequestContext } from '../common/request-context/request-context';
import {
  type JobContract,
  type JobEnvelope,
  jsonByteLength,
  MAX_JSON_BYTES,
  queueForJobType,
} from './job-contract';

/**
 * A Prisma interactive-transaction client. The `$transaction?: never` brand
 * makes passing the root client a compile error: enqueueing outside a
 * transaction would reintroduce dual writes (D16).
 */
export type JobTx = Prisma.TransactionClient & { $transaction?: never };

export interface EnqueueOptions {
  workspaceId: string;
  projectId?: string | null;
  createdById?: string | null;
  parentId?: string | null;
  /** Short human label for the Operations list (≤ 200 chars). */
  summary?: string;
}

export type MessageTarget = Pick<
  Operation,
  'id' | 'workspaceId' | 'jobType' | 'attempt'
>;

const MAX_SUMMARY_LENGTH = 200;

/**
 * The only way to start background work. Creates the `Operation` ledger row
 * and its outbox message in the caller's transaction; the worker's relay
 * publishes after commit. A rolled-back transaction publishes nothing.
 */
@Injectable()
export class OutboxService {
  async enqueue<Input extends z.ZodType>(
    tx: JobTx,
    contract: JobContract<Input>,
    input: z.input<Input>,
    options: EnqueueOptions,
  ): Promise<Operation> {
    assertTransaction(tx);
    const parsed: unknown = contract.input.parse(input);
    if (jsonByteLength(parsed) > MAX_JSON_BYTES) {
      throw new AppException('PAYLOAD_TOO_LARGE', {
        message: 'Operation input exceeds 16 KB',
        hint: 'Store large data elsewhere (e.g. an uploaded file) and pass a reference.',
      });
    }
    const operation = await tx.operation.create({
      data: {
        workspaceId: options.workspaceId,
        projectId: options.projectId ?? null,
        createdById: options.createdById ?? null,
        parentId: options.parentId ?? null,
        summary: options.summary?.slice(0, MAX_SUMMARY_LENGTH),
        type: contract.operationType,
        jobType: contract.type,
        ...(parsed === undefined ? {} : { input: parsed as Prisma.InputJsonValue }),
      },
    });
    await this.writeMessage(tx, operation);
    return operation;
  }

  /**
   * Queues a message for the operation's CURRENT attempt. Used for the first
   * attempt, retries (with a delay) and recoveries.
   */
  async writeMessage(
    tx: JobTx,
    target: MessageTarget,
    availableAt?: Date,
  ): Promise<void> {
    assertTransaction(tx);
    const payload: JobEnvelope = {
      operationId: target.id,
      workspaceId: target.workspaceId,
      attempt: target.attempt,
    };
    const headers: Record<string, string | number> = {
      'x-attempt': target.attempt,
      'x-workspace-id': target.workspaceId,
    };
    // W3C traceparent, so the worker's job span links to this request.
    propagation.inject(context.active(), headers);
    const requestId = RequestContext.get()?.requestId;
    if (requestId) headers['x-correlation-id'] = requestId;
    await tx.outboxMessage.create({
      data: {
        routingKey: queueForJobType(target.jobType),
        type: target.jobType,
        payload,
        headers,
        operationId: target.id,
        ...(availableAt ? { availableAt } : {}),
      },
    });
  }
}

function assertTransaction(tx: JobTx): void {
  // Backstop for callers that cast around the type brand.
  if (typeof (tx as { $transaction?: unknown }).$transaction === 'function') {
    throw new Error('OutboxService must be called inside prisma.$transaction (D16)');
  }
}
