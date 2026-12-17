import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@specagentify/database';
import { projectSettingsSchema } from '@specagentify/shared';
import { IdempotencyService } from '../common/idempotency/idempotency.service';
import type { AppEnv } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';

const BATCH = 1_000;
/** Activity rows go in bigger batches with a short pause between them. */
const ACTIVITY_BATCH = 5_000;
const ACTIVITY_PAUSE_MS = 100;
const retentionDaysSchema = projectSettingsSchema.shape.activityRetentionDays;

/** A project's activity retention; 30 days when unset or malformed. */
export function activityRetentionDays(settings: unknown): number {
  const value =
    typeof settings === 'object' && settings !== null
      ? (settings as Record<string, unknown>).activityRetentionDays
      : undefined;
  const parsed = retentionDaysSchema.safeParse(value);
  return parsed.success ? parsed.data : 30;
}
const SENT_OUTBOX_RETENTION_DAYS = 7;
const PROCESSED_MESSAGE_RETENTION_DAYS = 14;
/** Alerts are worth little after a quarter (S21). */
const NOTIFICATION_RETENTION_DAYS = 90;
/** Evaluation runs (S17); suites are kept. */
const EVAL_RUN_RETENTION_DAYS = 90;
/** Uncommitted import previews are useless after expiry; keep a day for support. */
const EXPIRED_PREVIEW_GRACE_DAYS = 1;

export interface RetentionResult {
  operations: number;
  outboxMessages: number;
  processedMessages: number;
  importPreviews: number;
  idempotencyRecords: number;
  /** Expired OAuth sign-in requests (S08). */
  oauthRequests: number;
  /** Notifications older than 90 days (S21). */
  notifications: number;
  /** Evaluation runs older than 90 days (S17). */
  evalRuns: number;
  /** -1 when the activity step failed (the others still ran). */
  toolInvocations: number;
}

/**
 * Daily clean-up (04 §9). Cross-tenant by nature, so it uses raw SQL: the
 * tenant guard blocks model deletes without a `workspaceId` on purpose.
 * Deletes in small batches, each its own statement, so it never holds big
 * locks. Only terminal operations are deleted.
 */
@Injectable()
export class RetentionService {
  private readonly logger = new Logger(RetentionService.name);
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
    const oauthRequests = await this.deleteInBatches(
      (limit) => this.prisma.$executeRaw`
        DELETE FROM "OAuthAuthorizationRequest" WHERE "id" IN (
          SELECT "id" FROM "OAuthAuthorizationRequest"
          WHERE "expiresAt" < timezone('UTC', now()) - interval '1 day'
          LIMIT ${limit})`,
    );
    const notifications = await this.deleteInBatches(
      (limit) => this.prisma.$executeRaw`
        DELETE FROM "Notification" WHERE "id" IN (
          SELECT "id" FROM "Notification"
          WHERE "createdAt" < timezone('UTC', now()) - ${NOTIFICATION_RETENTION_DAYS}::int * interval '1 day'
          LIMIT ${limit})`,
    );
    const evalRuns = await this.deleteInBatches(
      (limit) => this.prisma.$executeRaw`
        DELETE FROM "EvalRun" WHERE "id" IN (
          SELECT "id" FROM "EvalRun"
          WHERE "createdAt" < timezone('UTC', now()) - ${EVAL_RUN_RETENTION_DAYS}::int * interval '1 day'
          LIMIT ${limit})`,
    );
    const idempotencyRecords = await this.idempotency.purgeExpired();
    const toolInvocations = await this.sweepActivity();
    return {
      toolInvocations,
      operations,
      outboxMessages,
      processedMessages,
      importPreviews,
      idempotencyRecords,
      oauthRequests,
      notifications,
      evalRuns,
    };
  }

  /**
   * Activity rows older than their project's `activityRetentionDays` (S12).
   * Settings are parsed in JS so one malformed value can't fail the SQL; a
   * failure here is logged and never stops the other clean-ups.
   */
  private async sweepActivity(): Promise<number> {
    try {
      const projects = await this.prisma.$queryRaw<
        Array<{ id: string; settings: unknown }>
      >`
        SELECT "id", "settings" FROM "Project"`;
      let total = 0;
      for (const project of projects) {
        const days = activityRetentionDays(project.settings);
        total += await this.deleteInBatches(
          (limit) => this.prisma.$executeRaw`
            DELETE FROM "ToolInvocation" WHERE "id" IN (
              SELECT "id" FROM "ToolInvocation"
              WHERE "projectId" = ${project.id}::uuid
                AND "createdAt" < timezone('UTC', now()) - ${days}::int * interval '1 day'
              LIMIT ${limit})`,
          ACTIVITY_BATCH,
          ACTIVITY_PAUSE_MS,
        );
      }
      return total;
    } catch (error) {
      this.logger.error(`Activity retention failed: ${(error as Error).message}`);
      return -1;
    }
  }

  private async deleteInBatches(
    run: (limit: number) => Prisma.PrismaPromise<number>,
    batch = BATCH,
    pauseMs = 0,
  ): Promise<number> {
    let total = 0;
    for (;;) {
      const deleted = await run(batch);
      total += deleted;
      if (deleted < batch) return total;
      if (pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  }
}
