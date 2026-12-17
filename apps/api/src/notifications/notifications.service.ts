import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { can, notificationTypeInfo } from '@specagentify/shared';
import type { AppEnv } from '../config/env';
import { type JobTx, OutboxService } from '../jobs/outbox.service';
import { emailProvider } from '../members/email-sender';
import { alertEmailJob } from './alert-email.job';
import {
  emailWanted,
  type NotificationEvent,
  recipientPermission,
  renderNotification,
} from './notification-templates';

/**
 * Turns an event into notifications (S21), in the caller's transaction so an
 * alert exists exactly when its cause committed. Duplicates are dropped by
 * the `(userId, workspaceId, dedupeKey)` unique index; each new row whose
 * person wants email gets one outbox email job.
 */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly outbox: OutboxService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  /** Returns how many notifications were created. Never throws for "nobody to tell". */
  async emit(tx: JobTx, event: NotificationEvent, now = new Date()): Promise<number> {
    const recipients = await this.recipients(tx, event);
    if (recipients.length === 0) return 0;

    const rendered = renderNotification(event, now);
    const created = await tx.notification.createManyAndReturn({
      data: recipients.map((userId) => ({
        workspaceId: event.workspaceId,
        userId,
        type: event.type,
        ...rendered,
      })),
      skipDuplicates: true,
      select: { id: true, userId: true },
    });
    if (created.length === 0 || emailProvider(this.config) === 'none') {
      return created.length;
    }

    const preferences = await tx.notificationPreference.findMany({
      where: { userId: { in: created.map((row) => row.userId) }, type: event.type },
      select: { userId: true, email: true },
    });
    const byUser = new Map(preferences.map((pref) => [pref.userId, pref]));
    for (const row of created) {
      if (!emailWanted(event.type, byUser.get(row.userId))) continue;
      await this.outbox.enqueue(
        tx,
        alertEmailJob,
        { notificationId: row.id },
        {
          workspaceId: event.workspaceId,
          summary: `Alert email: ${notificationTypeInfo[event.type].label}`,
        },
      );
    }
    return created.length;
  }

  /** Members of a live workspace allowed to see this type. */
  private async recipients(tx: JobTx, event: NotificationEvent): Promise<string[]> {
    const workspace = await tx.workspace.findFirst({
      where: { id: event.workspaceId, deletedAt: null },
      select: { id: true },
    });
    if (!workspace) return [];
    const members = await tx.workspaceMember.findMany({
      where: { workspaceId: event.workspaceId },
      select: { userId: true, role: true },
    });
    if (event.type === 'apikey.expiring') {
      const creator = members.find(
        (m) => m.userId === event.createdById && can(m.role, 'apikeys:manage:own'),
      );
      if (creator) return [creator.userId];
      return members.filter((m) => can(m.role, 'apikeys:manage')).map((m) => m.userId);
    }
    const permission = recipientPermission[event.type];
    return members
      .filter((m) => can(m.role, permission))
      .filter(
        (m) => event.type !== 'enrichment.ready' || m.userId === event.startedById,
      )
      .map((m) => m.userId);
  }
}
