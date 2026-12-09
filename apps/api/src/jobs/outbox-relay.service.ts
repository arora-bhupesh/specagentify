import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { Prisma } from '@specagentify/database';
import {
  BrokerUnavailableError,
  MESSAGE_BUS,
  type MessageBus,
} from '../messaging/message-bus';
import { PrismaService } from '../prisma/prisma.service';
import { safeMessage } from './errors';
import { JOBS_TIMINGS, type JobsTimings } from './jobs-timings';

interface ClaimedRow {
  id: string;
  routingKey: string;
  type: string;
  payload: Prisma.JsonValue;
  headers: Prisma.JsonValue;
  attempts: number;
}

const MAX_BACKOFF_MS = 30_000;

/**
 * Worker-only. Publishes committed outbox rows — the ONLY code that publishes
 * to the broker (D16; ESLint keeps it that way).
 *
 * Rows are claimed with a short `UPDATE … FOR UPDATE SKIP LOCKED` (several
 * workers never take the same row) and published OUTSIDE any transaction, so
 * no row lock or pooled connection is held while waiting on the broker. A
 * crash between publish and `sentAt` re-sends the row once its claim expires;
 * consumers skip duplicates by attempt and status.
 */
@Injectable()
export class OutboxRelay implements OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelay.name);
  private running?: Promise<void>;
  private stopped = true;
  private wake?: () => void;
  private brokerBackoffMs = 0;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(MESSAGE_BUS) private readonly bus: MessageBus,
    @Inject(JOBS_TIMINGS) private readonly timings: JobsTimings,
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.running = this.loop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.wake?.();
    await this.running;
  }

  /** Backstop when the app closes without `WorkerLifecycle.drain()`. */
  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }

  /** One claim-and-publish pass. Returns how many rows were claimed. */
  async tick(): Promise<number> {
    if (!this.bus.isReady()) {
      this.brokerBackoffMs = nextBackoff(this.brokerBackoffMs);
      return 0;
    }
    const rows = await this.claim();
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index]!;
      try {
        await this.publish(row);
        await this.prisma.outboxMessage.update({
          where: { id: row.id },
          data: { sentAt: new Date(), lockedUntil: null, lastError: null },
        });
        this.brokerBackoffMs = 0;
      } catch (error) {
        if (error instanceof BrokerUnavailableError) {
          // Don't burn the rest of the batch; hand the rows back unchanged.
          this.brokerBackoffMs = nextBackoff(this.brokerBackoffMs);
          await this.release(rows.slice(index).map((r) => r.id));
          this.logger.warn(`Broker unavailable; outbox paused (${error.message})`);
          break;
        }
        await this.recordFailure(row, error as Error);
      }
    }
    return rows.length;
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      let claimed = 0;
      try {
        claimed = await this.tick();
      } catch (error) {
        this.logger.error(`Outbox relay pass failed: ${(error as Error).message}`);
        this.brokerBackoffMs = nextBackoff(this.brokerBackoffMs);
      }
      // A full batch means there's more waiting: go again immediately.
      if (claimed < this.timings.relayBatchSize || this.brokerBackoffMs > 0) {
        await this.sleep(Math.max(this.timings.relayPollMs, this.brokerBackoffMs));
      }
    }
  }

  private claim(): Promise<ClaimedRow[]> {
    // Prisma stores DateTime as UTC in `timestamp without time zone`.
    return this.prisma.$queryRaw<ClaimedRow[]>`
      UPDATE "OutboxMessage"
      SET "lockedUntil" = timezone('UTC', now()) + ${this.timings.relayClaimSeconds}::int * interval '1 second',
          "attempts" = "attempts" + 1
      WHERE "id" IN (
        SELECT "id" FROM "OutboxMessage"
        WHERE "sentAt" IS NULL
          AND "availableAt" <= timezone('UTC', now())
          AND ("lockedUntil" IS NULL OR "lockedUntil" < timezone('UTC', now()))
        ORDER BY "availableAt"
        LIMIT ${this.timings.relayBatchSize}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "id", "routingKey", "type", "payload", "headers", "attempts"`;
  }

  private async publish(row: ClaimedRow): Promise<void> {
    const { 'x-correlation-id': correlationId, ...headers } = (row.headers ??
      {}) as Record<string, string | number>;
    await this.bus.publish({
      messageId: row.id,
      routingKey: row.routingKey,
      type: row.type,
      payload: row.payload,
      headers,
      correlationId: correlationId === undefined ? undefined : String(correlationId),
    });
  }

  private async release(ids: string[]): Promise<void> {
    await this.prisma.outboxMessage.updateMany({
      where: { id: { in: ids } },
      data: { lockedUntil: null },
    });
  }

  private async recordFailure(row: ClaimedRow, error: Error): Promise<void> {
    const delayMs = Math.min(1_000 * 2 ** Math.min(row.attempts, 10), 5 * 60_000);
    this.logger.warn(`Outbox message ${row.id} not published: ${error.message}`);
    await this.prisma.outboxMessage.update({
      where: { id: row.id },
      data: {
        lockedUntil: null,
        lastError: safeMessage(error.message).slice(0, 1_000),
        availableAt: new Date(Date.now() + delayMs),
      },
    });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
}

function nextBackoff(current: number): number {
  return Math.min(current === 0 ? 1_000 : current * 2, MAX_BACKOFF_MS);
}
