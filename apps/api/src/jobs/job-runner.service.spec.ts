import type { DiscoveryService, Reflector } from '@nestjs/core';
import type { Operation } from '@specagentify/database';
import { z } from 'zod';
import type { IncomingMessage } from '../messaging/message-consumer';
import type { PrismaService } from '../prisma/prisma.service';
import { NonRetryableJobError, RetryableJobError } from './errors';
import { defineJob } from './job-contract';
import type { JobContext } from './job-handler.decorator';
import { JobRunner } from './job-runner.service';
import { DEFAULT_JOBS_TIMINGS } from './jobs-timings';
import type { OperationLifecycleService } from './operation-lifecycle.service';

const WS = '11111111-1111-4111-8111-111111111111';
const OP = '22222222-2222-4222-8222-222222222222';

const job = defineJob({
  type: 'maintenance.test.v1',
  operationType: 'RETENTION_SWEEP',
  input: z.object({ n: z.number() }),
  maxAttempts: 3,
});

function operation(overrides: Partial<Operation> = {}): Operation {
  return {
    id: OP,
    workspaceId: WS,
    projectId: null,
    createdById: null,
    type: 'RETENTION_SWEEP',
    jobType: job.type,
    status: 'QUEUED',
    summary: null,
    input: { n: 1 },
    output: null,
    progress: null,
    errorCode: null,
    errorMessage: null,
    attempt: 1,
    cancelRequested: false,
    toolCount: null,
    promptTokens: null,
    completionTokens: null,
    costMicroUsd: null,
    durationMs: null,
    parentId: null,
    queuedAt: new Date(),
    startedAt: null,
    heartbeatAt: null,
    finishedAt: null,
    deadLetteredAt: null,
    ...overrides,
  };
}

function message(overrides: Partial<IncomingMessage> = {}): IncomingMessage {
  return {
    messageId: 'm1',
    type: job.type,
    payload: { operationId: OP, workspaceId: WS, attempt: 1 },
    headers: {},
    correlationId: undefined,
    redelivered: false,
    ...overrides,
  };
}

function setup(
  row: Operation | null,
  run: (ctx: JobContext) => Promise<unknown> = async () => ({ ok: true }),
  claimed = 1,
) {
  const prisma = {
    operation: {
      findFirst: jest.fn().mockResolvedValue(row),
      updateMany: jest
        .fn()
        // claim QUEUED → RUNNING, then any later update
        .mockResolvedValueOnce({ count: claimed })
        .mockResolvedValue({ count: 1 }),
    },
  };
  const lifecycle = {
    scheduleRetry: jest.fn().mockResolvedValue(true),
    fail: jest.fn().mockResolvedValue(true),
  };
  const runner = new JobRunner(
    {} as DiscoveryService,
    {} as Reflector,
    prisma as unknown as PrismaService,
    lifecycle as unknown as OperationLifecycleService,
    DEFAULT_JOBS_TIMINGS,
  );
  const handler = { run: jest.fn(run) };
  runner.register(job, handler);
  return { runner, prisma, lifecycle, handler };
}

describe('JobRunner', () => {
  it('runs the handler and records success', async () => {
    const { runner, prisma, handler } = setup(operation());
    await expect(runner.handle(message())).resolves.toBe('ack');
    expect(prisma.operation.updateMany.mock.calls[0]![0]).toEqual({
      where: { id: OP, workspaceId: WS, status: 'QUEUED', attempt: 1 },
      data: expect.objectContaining({ status: 'RUNNING' }),
    });
    expect(handler.run.mock.calls[0]![0].input).toEqual({ n: 1 });
    expect(prisma.operation.updateMany.mock.calls[1]![0]).toEqual({
      where: { id: OP, workspaceId: WS, status: 'RUNNING', attempt: 1 },
      data: expect.objectContaining({ status: 'SUCCEEDED', output: { ok: true } }),
    });
  });

  it('dead-letters unknown job types and malformed envelopes', async () => {
    const { runner, handler } = setup(operation());
    await expect(
      runner.handle(message({ type: 'maintenance.other.v1' })),
    ).resolves.toBe('dead');
    await expect(
      runner.handle(message({ payload: { operationId: 'nope' } })),
    ).resolves.toBe('dead');
    await expect(runner.handle(message({ payload: undefined }))).resolves.toBe('dead');
    expect(handler.run).not.toHaveBeenCalled();
  });

  it.each([
    ['the operation was purged', null],
    ['it already finished', operation({ status: 'SUCCEEDED' })],
    ['it was cancelled', operation({ status: 'CANCELLED' })],
    ['the message is from an older attempt', operation({ attempt: 2 })],
  ])('acks and skips when %s', async (_reason, row) => {
    const { runner, handler, prisma } = setup(row);
    await expect(runner.handle(message())).resolves.toBe('ack');
    expect(handler.run).not.toHaveBeenCalled();
    expect(prisma.operation.updateMany).not.toHaveBeenCalled();
  });

  it('skips a duplicate while another run holds the attempt (no takeover)', async () => {
    const { runner, handler } = setup(operation(), undefined, 0);
    await expect(runner.handle(message({ redelivered: true }))).resolves.toBe('ack');
    expect(handler.run).not.toHaveBeenCalled();
  });

  it('fails and dead-letters an attempt beyond the budget without running it', async () => {
    const { runner, handler, lifecycle } = setup(operation({ attempt: 4 }));
    const result = await runner.handle(
      message({ payload: { operationId: OP, workspaceId: WS, attempt: 4 } }),
    );
    expect(result).toBe('dead');
    expect(handler.run).not.toHaveBeenCalled();
    expect(lifecycle.fail).toHaveBeenCalledWith(
      expect.objectContaining({ id: OP }),
      'QUEUED',
      expect.objectContaining({ code: 'ATTEMPTS_EXHAUSTED' }),
      true,
    );
  });

  it('schedules the next attempt for a retryable error', async () => {
    const { runner, lifecycle } = setup(operation(), async () => {
      throw new RetryableJobError('UPSTREAM_DOWN', 'Upstream unavailable', 2_500);
    });
    await expect(runner.handle(message())).resolves.toBe('ack');
    expect(lifecycle.scheduleRetry).toHaveBeenCalledWith(
      expect.objectContaining({ id: OP, attempt: 1, status: 'RUNNING' }),
      'RUNNING',
      2_500,
      expect.objectContaining({ code: 'UPSTREAM_DOWN', retryable: true }),
    );
    expect(lifecycle.fail).not.toHaveBeenCalled();
  });

  it('dead-letters when a retryable error has no attempts left', async () => {
    const { runner, lifecycle } = setup(operation({ attempt: 3 }), async () => {
      throw new RetryableJobError('UPSTREAM_DOWN', 'Upstream unavailable');
    });
    const result = await runner.handle(
      message({ payload: { operationId: OP, workspaceId: WS, attempt: 3 } }),
    );
    expect(result).toBe('dead');
    expect(lifecycle.scheduleRetry).not.toHaveBeenCalled();
    expect(lifecycle.fail).toHaveBeenCalledWith(
      expect.anything(),
      'RUNNING',
      expect.objectContaining({ code: 'UPSTREAM_DOWN' }),
      true,
    );
  });

  it('fails immediately (not dead-lettered) on a non-retryable error', async () => {
    const { runner, lifecycle } = setup(operation(), async () => {
      throw new NonRetryableJobError('BAD_SPEC', 'The spec is invalid');
    });
    await expect(runner.handle(message())).resolves.toBe('ack');
    expect(lifecycle.fail).toHaveBeenCalledWith(
      expect.anything(),
      'RUNNING',
      expect.objectContaining({ code: 'BAD_SPEC' }),
      false,
    );
  });

  it('fails when the stored input no longer matches the contract', async () => {
    const { runner, lifecycle, handler } = setup(operation({ input: { n: 'x' } }));
    await runner.handle(message());
    expect(handler.run).not.toHaveBeenCalled();
    expect(lifecycle.fail).toHaveBeenCalledWith(
      expect.anything(),
      'RUNNING',
      expect.objectContaining({ code: 'VALIDATION_FAILED' }),
      false,
    );
  });

  it('rejects a result over 16 KB', async () => {
    const { runner, lifecycle } = setup(operation(), async () => ({
      blob: 'x'.repeat(17_000),
    }));
    await runner.handle(message());
    expect(lifecycle.fail).toHaveBeenCalledWith(
      expect.anything(),
      'RUNNING',
      expect.objectContaining({ code: 'OUTPUT_TOO_LARGE' }),
      false,
    );
  });

  it('marks the operation CANCELLED when the handler sees a cancel request', async () => {
    const { runner, prisma } = setup(operation(), async (ctx) => {
      await ctx.throwIfCancelled();
      return undefined;
    });
    prisma.operation.findFirst
      .mockResolvedValueOnce(operation())
      .mockResolvedValueOnce({ cancelRequested: true });
    await expect(runner.handle(message())).resolves.toBe('ack');
    expect(prisma.operation.updateMany.mock.calls[1]![0]).toEqual({
      where: { id: OP, workspaceId: WS, status: 'RUNNING', attempt: 1 },
      data: expect.objectContaining({ status: 'CANCELLED' }),
    });
  });

  it('consumes only queues that have handlers', () => {
    const { runner } = setup(null);
    expect(runner.queues()).toEqual(['maintenance']);
    expect(runner.maxAttemptsFor(job.type)).toBe(3);
    expect(runner.maxAttemptsFor('import.unknown.v1')).toBe(3);
  });
});
