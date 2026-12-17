import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  SPIKE_MIN_CALLS,
  SPIKE_MIN_ERROR_RATE,
  SPIKE_WINDOW_MINUTES,
} from './error-spike';
import { NotificationsService } from './notifications.service';

const EXPIRY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const BATCH = 200;

export type ScanResult = { expiringKeys: number; spikes: number; notified: number };

/**
 * The worker's periodic alert sources (S21), run by the scheduler under its
 * advisory lock. Every candidate is emitted in its own short transaction;
 * the dedupe key makes the repeats of later scans no-ops.
 */
@Injectable()
export class NotificationScanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  async scan(now = new Date()): Promise<ScanResult> {
    const keys = await this.expiringKeys(now);
    const spikes = await this.errorSpikes(now);
    return {
      expiringKeys: keys.seen,
      spikes: spikes.seen,
      notified: keys.notified + spikes.notified,
    };
  }

  /**
   * Live keys expiring within 7 days. The old half of a rotation is skipped:
   * rotating shortens its expiry to the grace period on purpose.
   */
  private async expiringKeys(now: Date): Promise<{ seen: number; notified: number }> {
    const until = new Date(now.getTime() + EXPIRY_WINDOW_MS);
    let seen = 0;
    let notified = 0;
    let after: { expiresAt: Date; id: string } | null = null;
    for (;;) {
      const keys: Array<{
        id: string;
        workspaceId: string;
        name: string;
        createdById: string;
        expiresAt: Date | null;
      }> = await this.prisma.apiKey.findMany({
        where: {
          revokedAt: null,
          rotatedToId: null,
          expiresAt: { gt: now, lte: until },
          workspace: { deletedAt: null },
          ...(after
            ? {
                OR: [
                  { expiresAt: { gt: after.expiresAt } },
                  { expiresAt: after.expiresAt, id: { gt: after.id } },
                ],
              }
            : {}),
        },
        orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
        take: BATCH,
        select: {
          id: true,
          workspaceId: true,
          name: true,
          createdById: true,
          expiresAt: true,
        },
      });
      for (const key of keys) {
        seen++;
        notified += await this.prisma.$transaction((tx) =>
          this.notifications.emit(
            tx,
            {
              type: 'apikey.expiring',
              workspaceId: key.workspaceId,
              keyId: key.id,
              keyName: key.name,
              createdById: key.createdById,
              expiresAt: key.expiresAt!,
            },
            now,
          ),
        );
      }
      if (keys.length < BATCH) return { seen, notified };
      const last = keys[keys.length - 1]!;
      after = { expiresAt: last.expiresAt!, id: last.id };
    }
  }

  /** Projects (not trashed, live workspace) failing a quarter of 20+ calls in 15 minutes. */
  private async errorSpikes(now: Date): Promise<{ seen: number; notified: number }> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        projectId: string;
        workspaceId: string;
        slug: string;
        name: string;
        calls: number;
        errors: number;
      }>
    >`
      SELECT p."id" AS "projectId", p."workspaceId", p."slug", p."name",
             s."calls", s."errors"
      FROM (
        SELECT "projectId", count(*)::int AS "calls",
               count(*) FILTER (WHERE NOT "ok")::int AS "errors"
        FROM "ToolInvocation"
        WHERE "createdAt" >= timezone('UTC', now()) - make_interval(mins => ${SPIKE_WINDOW_MINUTES}::int)
          -- Evaluations (S17) try made-up values on purpose.
          AND "caller" <> 'EVAL'
        GROUP BY "projectId"
        HAVING count(*) >= ${SPIKE_MIN_CALLS}
           AND count(*) FILTER (WHERE NOT "ok") >= count(*) * ${SPIKE_MIN_ERROR_RATE}::float8
      ) s
      JOIN "Project" p ON p."id" = s."projectId" AND p."deletedAt" IS NULL
      JOIN "Workspace" w ON w."id" = p."workspaceId" AND w."deletedAt" IS NULL
      LIMIT 500`;
    let notified = 0;
    for (const row of rows) {
      notified += await this.prisma.$transaction((tx) =>
        this.notifications.emit(
          tx,
          {
            type: 'activity.error_rate_spike',
            workspaceId: row.workspaceId,
            projectId: row.projectId,
            projectSlug: row.slug,
            projectName: row.name,
            calls: row.calls,
            errors: row.errors,
          },
          now,
        ),
      );
    }
    return { seen: rows.length, notified };
  }
}
