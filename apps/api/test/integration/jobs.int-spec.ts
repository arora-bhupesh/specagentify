/**
 * The job pipeline against a real RabbitMQ (S04 story scenarios): outbox →
 * relay → broker → runner, retries, dead letters, lost workers, broker outage
 * and a deleted queue. Each run uses its own topology prefix, removed after.
 */
import { Injectable, Module } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Operation } from '@specagentify/database';
import amqplib from 'amqplib';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { z } from 'zod';
import { NonRetryableJobError, RetryableJobError } from '../../src/jobs/errors';
import { defineJob } from '../../src/jobs/job-contract';
import { JobHandler, type JobContext } from '../../src/jobs/job-handler.decorator';
import type { JobsTimings } from '../../src/jobs/jobs-timings';
import { OutboxService } from '../../src/jobs/outbox.service';
import { ReaperService } from '../../src/jobs/reaper.service';
import { WorkerLifecycle } from '../../src/jobs/worker-lifecycle.service';
import { BrokerConnection } from '../../src/messaging/broker-connection';
import { describeTopology, topologyNames } from '../../src/messaging/topology';
import { PrismaService } from '../../src/prisma/prisma.service';
import type { WorkerModuleOptions } from '../../src/worker.module';

const BROKER_URL = process.env.RABBITMQ_URL!;
const PREFIX = `sa-it-${randomBytes(3).toString('hex')}`;
const names = topologyNames(PREFIX);

const TIMINGS: Partial<JobsTimings> = {
  relayPollMs: 50,
  heartbeatMs: 200,
  leaseMs: 1_000,
  lostQueuedMs: 1_000,
  drainMs: 2_000,
};

// --- Test jobs -----------------------------------------------------------------

const behaviour = z.enum(['ok', 'fail-once', 'always-retry', 'fatal', 'block']);
const testJob = defineJob({
  type: 'maintenance.it-test.v1',
  operationType: 'RETENTION_SWEEP',
  input: z.object({ behaviour }),
  maxAttempts: 3,
});
/** Routed to a queue nobody consumes in these tests. */
const probeJob = defineJob({
  type: 'import.it-probe.v1',
  operationType: 'OPENAPI_IMPORT',
  input: z.object({}),
});

const calls = new Map<string, number>();
const effects = new Map<string, number>();
let releaseBlocked: (() => void) | undefined;

@Injectable()
@JobHandler(testJob)
class TestJobHandler {
  async run(
    ctx: JobContext<{ behaviour: z.infer<typeof behaviour> }>,
  ): Promise<unknown> {
    const id = ctx.operation.id;
    calls.set(id, (calls.get(id) ?? 0) + 1);
    // The business effect: exactly once per operation, whatever happens.
    await ctx.once('effect', async () => {
      effects.set(id, (effects.get(id) ?? 0) + 1);
    });
    switch (ctx.input.behaviour) {
      case 'fail-once':
        if (ctx.attempt === 1)
          throw new RetryableJobError('FLAKY', 'Flaky upstream', 20);
        break;
      case 'always-retry':
        throw new RetryableJobError('DOWN', 'Upstream down', 20);
      case 'fatal':
        throw new NonRetryableJobError('BAD_INPUT', 'The spec is invalid');
      case 'block':
        // First attempt hangs like a stuck worker; later attempts finish.
        if (ctx.attempt === 1)
          await new Promise<void>((resolve) => (releaseBlocked = resolve));
        break;
    }
    return { attempt: ctx.attempt };
  }
}

@Module({ providers: [TestJobHandler] })
class TestJobsModule {}

// --- Helpers -----------------------------------------------------------------

async function startWorker(
  overrides: { url?: string; timings?: Partial<JobsTimings> } = {},
): Promise<NestExpressApplication> {
  const { WorkerModule } = await import('../../src/worker.module');
  const options: WorkerModuleOptions = {
    messaging: {
      topologyPrefix: PREFIX,
      publishTimeoutMs: 3_000,
      ...(overrides.url ? { url: overrides.url } : {}),
    },
    timings: { ...TIMINGS, ...overrides.timings },
    handlers: [TestJobsModule],
  };
  const moduleRef = await Test.createTestingModule({
    imports: [WorkerModule.forRoot(options)],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    bufferLogs: true,
  });
  app.setGlobalPrefix('api');
  await app.init();
  return app;
}

async function stopWorker(app: NestExpressApplication | undefined): Promise<void> {
  if (!app) return;
  await app.get(WorkerLifecycle).drain();
  await app.close();
}

async function waitFor<T>(
  probe: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (done(value)) return value;
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting; last value: ${JSON.stringify(value)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('Job pipeline (RabbitMQ)', () => {
  let worker: NestExpressApplication | undefined;
  let prisma: PrismaService;
  let outbox: OutboxService;
  let workspaceId: string;
  let admin: amqplib.ChannelModel;

  const operation = (id: string): Promise<Operation> =>
    prisma.operation.findFirstOrThrow({ where: { id, workspaceId } });

  const settled = (id: string): Promise<Operation> =>
    waitFor(
      () => operation(id),
      (op) =>
        op.status === 'SUCCEEDED' ||
        op.status === 'FAILED' ||
        op.status === 'CANCELLED',
    );

  const enqueue = (
    input: { behaviour: z.infer<typeof behaviour> },
    contract = testJob,
  ): Promise<Operation> =>
    prisma.$transaction((tx) =>
      outbox.enqueue(tx, contract as typeof testJob, input, { workspaceId }),
    );

  beforeAll(async () => {
    admin = await amqplib.connect(BROKER_URL);
    worker = await startWorker();
    prisma = worker.get(PrismaService);
    outbox = worker.get(OutboxService);
    const workspace = await prisma.workspace.create({
      data: { name: 'Jobs', slug: `jobs-${randomBytes(4).toString('hex')}` },
    });
    workspaceId = workspace.id;
  });

  afterAll(async () => {
    releaseBlocked?.();
    await stopWorker(worker);
    const channel = await admin.createChannel();
    const spec = describeTopology(names, 'classic');
    for (const queue of spec.queues) await channel.deleteQueue(queue.name);
    for (const exchange of spec.exchanges) await channel.deleteExchange(exchange.name);
    await admin.close();
  });

  it('reports the broker in worker readiness', async () => {
    const res = await waitFor(
      () => request(worker!.getHttpServer()).get('/api/health/ready'),
      (r) => r.status === 200,
    );
    expect(res.body.checks).toMatchObject({
      db: { status: 'up' },
      broker: { status: 'up' },
    });
  });

  it('publishes nothing when the enqueueing transaction rolls back', async () => {
    const before = await prisma.operation.count({ where: { workspaceId } });
    await expect(
      prisma.$transaction(async (tx) => {
        await outbox.enqueue(tx, testJob, { behaviour: 'ok' }, { workspaceId });
        throw new Error('business step failed');
      }),
    ).rejects.toThrow('business step failed');
    expect(await prisma.operation.count({ where: { workspaceId } })).toBe(before);
    expect(await prisma.outboxMessage.count({ where: { sentAt: null } })).toBe(0);
  });

  it('processes a committed job exactly once', async () => {
    const op = await enqueue({ behaviour: 'ok' });
    const done = await settled(op.id);
    expect(done).toMatchObject({
      status: 'SUCCEEDED',
      attempt: 1,
      output: { attempt: 1 },
    });
    expect(done.durationMs).not.toBeNull();
    expect(calls.get(op.id)).toBe(1);
    expect(effects.get(op.id)).toBe(1);
    // The relay records sentAt after the confirm, which can trail delivery.
    await waitFor(
      () => prisma.outboxMessage.findFirstOrThrow({ where: { operationId: op.id } }),
      (message) => message.sentAt !== null,
    );
  });

  it('retries a retryable failure, then succeeds', async () => {
    const op = await enqueue({ behaviour: 'fail-once' });
    const done = await settled(op.id);
    expect(done).toMatchObject({ status: 'SUCCEEDED', attempt: 2, errorCode: null });
    expect(calls.get(op.id)).toBe(2);
    expect(effects.get(op.id)).toBe(1);
  });

  it('fails a non-retryable error immediately, without dead-lettering', async () => {
    const op = await enqueue({ behaviour: 'fatal' });
    const done = await settled(op.id);
    expect(done).toMatchObject({
      status: 'FAILED',
      attempt: 1,
      errorCode: 'BAD_INPUT',
      errorMessage: 'The spec is invalid',
      deadLetteredAt: null,
    });
    expect(calls.get(op.id)).toBe(1);
  });

  it('dead-letters a job that runs out of attempts', async () => {
    const channel = await admin.createChannel();
    const before = (await channel.checkQueue(names.deadQueue)).messageCount;
    const op = await enqueue({ behaviour: 'always-retry' });
    const done = await settled(op.id);
    expect(done).toMatchObject({ status: 'FAILED', attempt: 3, errorCode: 'DOWN' });
    expect(done.deadLetteredAt).not.toBeNull();
    expect(calls.get(op.id)).toBe(3);
    await waitFor(
      async () => (await channel.checkQueue(names.deadQueue)).messageCount,
      (count) => count > before,
    );
    await channel.close();
  });

  it('recovers a job whose worker died mid-run, with the effect applied once', async () => {
    // Worker A takes the job and hangs; its heartbeat stops (simulated crash).
    await stopWorker(worker);
    const doomed = await startWorker({ timings: { heartbeatMs: 3_600_000 } });
    const op = await enqueue({ behaviour: 'block' });
    await waitFor(
      () => operation(op.id),
      (o) => o.status === 'RUNNING',
    );
    // RUNNING is set before the handler's effect lands: wait for it.
    await waitFor(
      async () => effects.get(op.id),
      (count) => count === 1,
    );

    // The crash: A's connection drops with the message unacked.
    await doomed.get(BrokerConnection).close();
    worker = await startWorker();

    // B gets the redelivery while the run still looks alive: skipped, no takeover.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(calls.get(op.id)).toBe(1);

    // Once the lease expires, the reaper starts attempt 2 and B finishes it.
    await waitFor(
      () => worker!.get(ReaperService).reap(),
      (result) => result.restarted === 1,
    );
    const done = await settled(op.id);
    expect(done).toMatchObject({ status: 'SUCCEEDED', attempt: 2 });
    expect(calls.get(op.id)).toBe(2);
    expect(effects.get(op.id)).toBe(1);

    // A wakes up late: its stale result is discarded.
    releaseBlocked?.();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await operation(op.id)).attempt).toBe(2);
    await doomed.close().catch(() => undefined);
  });

  it('keeps messages in the outbox while the broker is unreachable, then drains', async () => {
    await stopWorker(worker);
    worker = await startWorker({ url: 'amqp://specagentify:specagentify@127.0.0.1:1' });
    const op = await enqueue({ behaviour: 'ok' });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await operation(op.id)).toMatchObject({ status: 'QUEUED' });
    expect(
      await prisma.outboxMessage.findFirstOrThrow({ where: { operationId: op.id } }),
    ).toMatchObject({ sentAt: null });
    const ready = await request(worker.getHttpServer()).get('/api/health/ready');
    expect(ready.status).toBe(503);
    expect(ready.body.checks.broker.status).toBe('down');

    // Broker back (the worker restarts with a reachable URL).
    await stopWorker(worker);
    worker = await startWorker();
    expect(await settled(op.id)).toMatchObject({ status: 'SUCCEEDED' });
  });

  it('notices a deleted queue: the publish is returned, the topology re-asserted, the message delivered', async () => {
    const channel = await admin.createChannel();
    await channel.deleteQueue(names.queue('import'));
    const op = await enqueue({ behaviour: 'ok' }, probeJob as never);

    const message = await waitFor(
      () => prisma.outboxMessage.findFirstOrThrow({ where: { operationId: op.id } }),
      (row) => row.sentAt !== null,
    );
    expect(message.attempts).toBeGreaterThanOrEqual(2);
    expect((await channel.checkQueue(names.queue('import'))).messageCount).toBe(1);
    await channel.close();
  });

  it('keeps consuming after its queue is deleted and re-created', async () => {
    const channel = await admin.createChannel();
    await channel.deleteQueue(names.queue('maintenance'));
    await channel.close();
    const op = await enqueue({ behaviour: 'ok' });
    expect(await settled(op.id)).toMatchObject({ status: 'SUCCEEDED' });
  });
});
