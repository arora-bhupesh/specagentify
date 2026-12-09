import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@specagentify/database';
import { IdempotencyService } from '../common/idempotency/idempotency.service';
import type { AppEnv } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';

const BATCH = 1_000;
const SENT_OUTBOX_RETENTION_DAYS = 7;
const PROCESSED_MESSAGE_RETENTION_DAYS = 14;
/** Uncommitted import previews are useless after expiry; keep a day for support. */
const EXPIRED_PREVIEW_GRACE_DAYS = 1;

export interface RetentionResult {
  operations: number;
  outboxMessages: number;
  processedMessages: number;
  importPreviews: number;
  idempotencyRecords: number;
}

/**
 * Daily clean-up (04 §9). Cross-tenant by nature, so it uses raw SQL: the
 * tenant guard blocks model deletes without a `workspaceId` on purpose.
 * Deletes in small batches, each its own statement, so it never holds big
 * locks. Only terminal operations are deleted.
 */
@Injectable()
export class RetentionService {
  private readonly operationRetentionDays: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly idempotency: IdempotencyService,
    config: ConfigService<AppEnv, true>,
  ) {
    this.operationRetentionDays = config.get('OPERATIONS_RETENTION_DAYS', {
      infer: true,
    });
  }

  async sweep(): Promise<RetentionResult> {
    const operations = await this.deleteInBatches(
      (limit) => this.prisma.$executeRaw`
        DELETE FROM "Operation" WHERE "id" IN (
          SELECT "id" FROM "Operation"
          WHERE "status" IN ('SUCCEEDED', 'FAILED', 'CANCELLED')
            AND "finishedAt" < timezone('UTC', now()) - ${this.operationRetentionDays}::int * interval '1 day'
          LIMIT ${limit})`,
    );
    const outboxMessages = await this.deleteInBatches(
      (limit) => this.prisma.$executeRaw`
        DELETE FROM "OutboxMessage" WHERE "id" IN (
          SELECT "id" FROM "OutboxMessage"
          WHERE "sentAt" < timezone('UTC', now()) - ${SENT_OUTBOX_RETENTION_DAYS}::int * interval '1 day'
          LIMIT ${limit})`,
    );
    const processedMessages = await this.deleteInBatches(
      (limit) => this.prisma.$executeRaw`
        DELETE FROM "ProcessedMessage" WHERE "key" IN (
          SELECT "key" FROM "ProcessedMessage"
          WHERE "processedAt" < timezone('UTC', now()) - ${PROCESSED_MESSAGE_RETENTION_DAYS}::int * interval '1 day'
          LIMIT ${limit})`,
    );
    const importPreviews = await this.deleteInBatches(
      (limit) => this.prisma.$executeRaw`
        DELETE FROM "ImportPreview" WHERE "id" IN (
          SELECT "id" FROM "ImportPreview"
          WHERE "committedAt" IS NULL
            AND "expiresAt" < timezone('UTC', now()) - ${EXPIRED_PREVIEW_GRACE_DAYS}::int * interval '1 day'
          LIMIT ${limit})`,
    );
    const idempotencyRecords = await this.idempotency.purgeExpired();
    return {
      operations,
      outboxMessages,
      processedMessages,
      importPreviews,
      idempotencyRecords,
    };
  }

  private async deleteInBatches(
    run: (limit: number) => Prisma.PrismaPromise<number>,
  ): Promise<number> {
    let total = 0;
    for (;;) {
      const deleted = await run(BATCH);
      total += deleted;
      if (deleted < BATCH) return total;
    }
  }
}
