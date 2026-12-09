import { Inject, Injectable, Logger } from '@nestjs/common';
import { DiscoveryService, Reflector } from '@nestjs/core';
import {
  context,
  propagation,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import type { Operation, Prisma } from '@specagentify/database';
import type {
  ConsumeOutcome,
  IncomingMessage,
  MessageConsumer,
} from '../messaging/message-consumer';
import type { JobQueue } from '../messaging/topology';
import { PrismaService } from '../prisma/prisma.service';
import { classifyJobError, JobCancelledError, NonRetryableJobError } from './errors';
import {
  DEFAULT_MAX_ATTEMPTS,
  type JobContract,
  jobEnvelopeSchema,
  jsonByteLength,
  MAX_JSON_BYTES,
} from './job-contract';
import {
  JOB_HANDLER_METADATA,
  type JobContext,
  type JobHandlerInstance,
} from './job-handler.decorator';
import { JOBS_TIMINGS, type JobsTimings } from './jobs-timings';
import {
  durationSince,
  OperationLifecycleService,
  TERMINAL_STATUSES,
} from './operation-lifecycle.service';
import { retryDelayMs } from './retry-policy';

interface RegisteredHandler {
  contract: JobContract;
  instance: JobHandlerInstance;
}

const tracer = trace.getTracer('specagentify-jobs');

/**
 * Consumes job messages and drives `Operation` through its states. Every step
 * is a conditional update on (status, attempt), which makes delivery
 * idempotent:
 *
 * - unknown job / malformed envelope → dead queue
 * - operation missing (purged) or terminal, or a stale attempt → ack, skip
 * - QUEUED → RUNNING only if nobody else claimed this attempt; otherwise
 *   ack and skip (a duplicate, or a redelivery while the first run is alive —
 *   if that run died, the reaper recovers it from its stale heartbeat)
 * - success → SUCCEEDED; retryable → QUEUED as the next attempt with a
 *   delayed outbox message; non-retryable → FAILED; exhausted → FAILED,
 *   dead-lettered, and the message copied to the dead queue
 *
 * The outcome is acked only after it is committed.
 */
@Injectable()
export class JobRunner {
  private readonly logger = new Logger(JobRunner.name);
  private readonly handlers = new Map<string, RegisteredHandler>();

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
    private readonly lifecycle: OperationLifecycleService,
    @Inject(JOBS_TIMINGS) private readonly timings: JobsTimings,
  ) {}

  /** Collects `@JobHandler` providers. Call once before `start`. */
  discover(): void {
    for (const wrapper of this.discovery.getProviders()) {
      const { metatype, instance } = wrapper;
      if (!metatype || !instance) continue;
      const contract = this.reflector.get<JobContract | undefined>(
        JOB_HANDLER_METADATA,
        metatype,
      );
      if (contract) this.register(contract, instance as JobHandlerInstance);
    }
  }

  register(contract: JobContract, instance: JobHandlerInstance): void {
    if (this.handlers.has(contract.type)) {
      throw new Error(`Duplicate job handler for "${contract.type}"`);
    }
    this.handlers.set(contract.type, { contract, instance });
  }

  /** Queues that have at least one handler; only these are consumed. */
  queues(): JobQueue[] {
    return [...new Set([...this.handlers.values()].map((h) => h.contract.queue))];
  }

  maxAttemptsFor(jobType: string): number {
    return this.handlers.get(jobType)?.contract.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  }

  async start(consumer: MessageConsumer): Promise<void> {
    for (const queue of this.queues()) {
      await consumer.consume(queue, (message) => this.handle(message));
      this.logger.log(`Consuming ${queue}`);
    }
  }

  async handle(message: IncomingMessage): Promise<ConsumeOutcome> {
    const entry = message.type ? this.handlers.get(message.type) : undefined;
    if (!entry) {
      this.logger.warn(`No handler for job type "${message.type}"; dead-lettered`);
      return 'dead';
    }
    const envelope = jobEnvelopeSchema.safeParse(message.payload);
    if (!envelope.success) {
      this.logger.warn(
        `Malformed ${message.type} message ${message.messageId}; dead-lettered`,
      );
      return 'dead';
    }
    const { operationId, workspaceId, attempt } = envelope.data;
    const operation = await this.prisma.operation.findFirst({
      where: { id: operationId, workspaceId },
    });
    if (!operation) return 'ack';
    if (operation.jobType !== message.type) {
      this.logger.warn(
        `Message type ${message.type} != operation ${operationId} job type`,
      );
      return 'dead';
    }
    if (TERMINAL_STATUSES.includes(operation.status) || operation.attempt !== attempt) {
      return 'ack';
    }
    if (attempt > entry.contract.maxAttempts) {
      await this.lifecycle.fail(
        operation,
        'QUEUED',
        {
          retryable: false,
          code: 'ATTEMPTS_EXHAUSTED',
          message: 'The job ran out of attempts.',
        },
        true,
      );
      return 'dead';
    }
    const now = new Date();
    const { count } = await this.prisma.operation.updateMany({
      where: { id: operationId, workspaceId, status: 'QUEUED', attempt },
      data: { status: 'RUNNING', startedAt: now, heartbeatAt: now },
    });
    if (count === 0) return 'ack';
    const running: Operation = {
      ...operation,
      status: 'RUNNING',
      startedAt: now,
      heartbeatAt: now,
    };
    return this.execute(entry, running, message);
  }

  private async execute(
    entry: RegisteredHandler,
    operation: Operation,
    message: IncomingMessage,
  ): Promise<ConsumeOutcome> {
    const parent = propagation.extract(ROOT_CONTEXT, message.headers);
    const span = tracer.startSpan(
      `job ${entry.contract.type}`,
      {
        kind: SpanKind.CONSUMER,
        attributes: {
          'messaging.system': 'rabbitmq',
          'messaging.operation.type': 'process',
          'job.type': entry.contract.type,
          'job.attempt': operation.attempt,
          'operation.id': operation.id,
          'workspace.id': operation.workspaceId,
        },
      },
      parent,
    );
    const heartbeat = setInterval(
      () => void this.beat(operation),
      this.timings.heartbeatMs,
    );
    heartbeat.unref();
    try {
      const input: unknown = entry.contract.input.parse(operation.input ?? undefined);
      const ctx = this.contextFor(operation, input, message);
      const output = await context.with(trace.setSpan(parent, span), () =>
        entry.instance.run(ctx),
      );
      if (jsonByteLength(output) > MAX_JSON_BYTES) {
        throw new NonRetryableJobError(
          'OUTPUT_TOO_LARGE',
          'The job result exceeds 16 KB.',
        );
      }
      await this.succeed(operation, output);
      return 'ack';
    } catch (error) {
      span.recordException(error as Error);
      span.setStatus({ code: SpanStatusCode.ERROR });
      return await this.onError(entry, operation, error);
    } finally {
      clearInterval(heartbeat);
      span.end();
    }
  }

  private async succeed(operation: Operation, output: unknown): Promise<void> {
    const now = new Date();
    const { count } = await this.prisma.operation.updateMany({
      where: this.current(operation),
      data: {
        status: 'SUCCEEDED',
        ...(output === undefined || output === null
          ? {}
          : { output: output as Prisma.InputJsonValue }),
        finishedAt: now,
        durationMs: durationSince(operation.startedAt, now),
        heartbeatAt: null,
        errorCode: null,
        errorMessage: null,
      },
    });
    if (count === 0) {
      // The reaper presumed this run dead and moved on (heartbeat stalled).
      this.logger.warn(
        `Operation ${operation.id} attempt ${operation.attempt} finished after losing its lease`,
      );
    }
  }

  private async onError(
    entry: RegisteredHandler,
    operation: Operation,
    error: unknown,
  ): Promise<ConsumeOutcome> {
    if (error instanceof JobCancelledError) {
      const now = new Date();
      await this.prisma.operation.updateMany({
        where: this.current(operation),
        data: {
          status: 'CANCELLED',
          finishedAt: now,
          durationMs: durationSince(operation.startedAt, now),
          heartbeatAt: null,
        },
      });
      return 'ack';
    }
    const classified = classifyJobError(error);
    // Full detail goes to logs only; the ledger keeps the curated message.
    this.logger.error(
      { err: error, operationId: operation.id, attempt: operation.attempt },
      `Job ${entry.contract.type} failed (${classified.code})`,
    );
    if (classified.retryable && operation.attempt < entry.contract.maxAttempts) {
      await this.lifecycle.scheduleRetry(
        operation,
        'RUNNING',
        retryDelayMs(operation.attempt, classified.retryAfterMs),
        classified,
      );
      return 'ack';
    }
    const exhausted = classified.retryable;
    await this.lifecycle.fail(operation, 'RUNNING', classified, exhausted);
    return exhausted ? 'dead' : 'ack';
  }

  private contextFor(
    operation: Operation,
    input: unknown,
    message: IncomingMessage,
  ): JobContext {
    return {
      operation,
      input,
      attempt: operation.attempt,
      correlationId: message.correlationId,
      setProgress: async (done, total) => {
        await this.prisma.operation.updateMany({
          where: this.current(operation),
          data: { progress: { done, total } },
        });
      },
      throwIfCancelled: async () => {
        const row = await this.prisma.operation.findFirst({
          where: { id: operation.id, workspaceId: operation.workspaceId },
          select: { cancelRequested: true },
        });
        if (row?.cancelRequested) throw new JobCancelledError();
      },
      once: (step, fn, options) =>
        this.prisma.$transaction(
          async (tx) => {
            const { count } = await tx.processedMessage.createMany({
              data: [{ key: `${operation.id}:${step}` }],
              skipDuplicates: true,
            });
            return count === 0 ? undefined : fn(tx);
          },
          options?.timeoutMs
            ? { timeout: options.timeoutMs, maxWait: 10_000 }
            : undefined,
        ),
    };
  }

  private async beat(operation: Operation): Promise<void> {
    try {
      await this.prisma.operation.updateMany({
        where: this.current(operation),
        data: { heartbeatAt: new Date() },
      });
    } catch (error) {
      this.logger.warn(
        `Heartbeat for ${operation.id} failed: ${(error as Error).message}`,
      );
    }
  }

  /** Matches this exact run: still RUNNING at this attempt. */
  private current(operation: Operation): Prisma.OperationWhereInput {
    return {
      id: operation.id,
      workspaceId: operation.workspaceId,
      status: 'RUNNING',
      attempt: operation.attempt,
    };
  }
}
