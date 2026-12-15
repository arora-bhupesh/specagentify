import { Injectable, Logger } from '@nestjs/common';
import { Cron, Interval, SchedulerRegistry } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { ReaperService } from './reaper.service';
import { RetentionService } from './retention.service';
import { SecretRotationService } from './secret-rotation.service';
import { OAuthRefreshService } from '../upstream-auth/oauth/oauth-refresh.service';
import { WorkspacePurgeService } from './workspace-purge.service';
import { NotificationScanService } from '../notifications/notification-scan.service';

const REAPER = 'jobs.reaper';
const RETENTION = 'jobs.retention';
const ROTATION = 'jobs.secret-rotation';
const PURGE = 'jobs.workspace-purge';
const OAUTH_REFRESH = 'jobs.oauth-refresh';
const NOTIFICATION_SCAN = 'jobs.notification-scan';
const INTERVALS = [REAPER, OAUTH_REFRESH, NOTIFICATION_SCAN];
const CRONS = [RETENTION, ROTATION, PURGE];

interface JobsStats {
  outboxBacklog: number;
  oldestUnsentSeconds: number | null;
  deadLettered24h: number;
}

/**
 * Periodic maintenance in the worker. Every worker runs the timers; a
 * transaction-scoped Postgres advisory lock makes exactly one of them do the
 * work per tick (a session lock is unreliable through Prisma's pool). The
 * lock key includes the schema, so parallel test schemas don't contend.
 *
 * Maintenance runs inline rather than as queued jobs: it has no workspace,
 * hence no `Operation` row, and both tasks are idempotent. A missed tick is
 * simply caught up by the next one.
 */
@Injectable()
export class SchedulerService {
  private readonly logger = new Logger(SchedulerService.name);
  private stopped = false;
  private readonly active = new Set<Promise<unknown>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: SchedulerRegistry,
    private readonly reaper: ReaperService,
    private readonly retention: RetentionService,
    private readonly rotation: SecretRotationService,
    private readonly workspacePurge: WorkspacePurgeService,
    private readonly oauthRefresh: OAuthRefreshService,
    private readonly notificationScan: NotificationScanService,
  ) {}

  @Interval(REAPER, 60_000)
  reaperTick(): Promise<void> {
    return this.track(REAPER, async () => {
      await this.reaper.reap();
      this.logger.log({ event: 'jobs.stats', ...(await this.stats()) }, 'jobs.stats');
    });
  }

  /** Refreshes OAuth tokens that expire within 10 minutes (S08). */
  @Interval(OAUTH_REFRESH, 5 * 60_000)
  oauthRefreshTick(): Promise<void> {
    return this.track(OAUTH_REFRESH, async () => {
      const result = await this.oauthRefresh.refreshExpiring();
      if (result.candidates > 0) {
        this.logger.log(
          { event: 'jobs.oauth_refresh', ...result },
          'OAuth refresh finished',
        );
      }
    });
  }

  /** Alerts for keys about to expire and error-rate spikes (S21). */
  @Interval(NOTIFICATION_SCAN, 15 * 60_000)
  notificationScanTick(): Promise<void> {
    return this.track(NOTIFICATION_SCAN, async () => {
      const result = await this.notificationScan.scan();
      if (result.notified > 0) {
        this.logger.log(
          { event: 'jobs.notification_scan', ...result },
          'Notification scan finished',
        );
      }
    });
  }

  @Cron('17 3 * * *', { name: RETENTION, timeZone: 'UTC' })
  retentionTick(): Promise<void> {
    return this.track(RETENTION, async () => {
      const result = await this.retention.sweep();
      this.logger.log(
        { event: 'jobs.retention', ...result },
        'Retention sweep finished',
      );
    });
  }

  @Cron('47 3 * * *', { name: ROTATION, timeZone: 'UTC' })
  rotationTick(): Promise<void> {
    return this.track(ROTATION, async () => {
      const result = await this.rotation.rotate();
      this.logger.log(
        { event: 'jobs.secret_rotation', ...result },
        'Secret rotation finished',
      );
    });
  }

  @Cron('27 4 * * *', { name: PURGE, timeZone: 'UTC' })
  purgeTick(): Promise<void> {
    return this.track(PURGE, async () => {
      const result = await this.workspacePurge.purge();
      this.logger.log(
        { event: 'jobs.workspace_purge', ...result },
        'Workspace purge finished',
      );
    });
  }

  /** Stops the timers and waits for a running tick (shutdown step 1). */
  async stop(): Promise<void> {
    this.stopped = true;
    for (const name of this.registry.getIntervals()) {
      if (INTERVALS.includes(name)) this.registry.deleteInterval(name);
    }
    for (const name of CRONS) {
      if (this.registry.doesExist('cron', name))
        void this.registry.getCronJob(name).stop();
    }
    await Promise.allSettled([...this.active]);
  }

  /** Runs `task` only if this worker wins the lock for it this tick. */
  async asLeader(name: string, task: () => Promise<void>): Promise<boolean> {
    return this.prisma.$transaction(
      async (tx) => {
        const [row] = await tx.$queryRaw<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(hashtext(current_schema() || ':' || ${name})) AS locked`;
        if (!row?.locked) return false;
        await task();
        return true;
      },
      // The lock lives as long as this transaction; the task itself uses
      // other connections.
      { maxWait: 5_000, timeout: 15 * 60_000 },
    );
  }

  async stats(): Promise<JobsStats> {
    const [row] = await this.prisma.$queryRaw<JobsStats[]>`
      SELECT
        (SELECT count(*) FROM "OutboxMessage" WHERE "sentAt" IS NULL)::int AS "outboxBacklog",
        (SELECT extract(epoch FROM timezone('UTC', now()) - min("availableAt"))::int
           FROM "OutboxMessage"
           WHERE "sentAt" IS NULL AND "availableAt" <= timezone('UTC', now())) AS "oldestUnsentSeconds",
        (SELECT count(*) FROM "Operation"
           WHERE "status" = 'FAILED'
             AND "deadLetteredAt" > timezone('UTC', now()) - interval '1 day')::int AS "deadLettered24h"`;
    return row ?? { outboxBacklog: 0, oldestUnsentSeconds: null, deadLettered24h: 0 };
  }

  private async track(name: string, task: () => Promise<void>): Promise<void> {
    if (this.stopped) return;
    const run = this.asLeader(name, task).catch((error: unknown) => {
      this.logger.error({ err: error }, `${name} failed`);
    });
    this.active.add(run);
    try {
      await run;
    } finally {
      this.active.delete(run);
    }
  }
}
