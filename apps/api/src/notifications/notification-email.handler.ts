import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  can,
  notificationTypeInfo,
  notificationTypes,
  type NotificationType,
} from '@specagentify/shared';
import type { AppEnv } from '../config/env';
import { JobHandler, type JobContext } from '../jobs/job-handler.decorator';
import { EMAIL_SENDER, type EmailSender } from '../members/email-sender';
import { publicWebUrl } from '../members/web-url';
import { PrismaService } from '../prisma/prisma.service';
import { alertEmailJob } from './alert-email.job';
import { emailWanted, recipientPermission } from './notification-templates';

function isType(value: string): value is NotificationType {
  return (notificationTypes as readonly string[]).includes(value);
}

/**
 * Sends one alert email (S21). Everything is re-checked at send time, so
 * turning email off, losing the role or leaving the workspace stops it even
 * after the alert was queued. A notification is emailed at most once.
 */
@Injectable()
@JobHandler(alertEmailJob)
export class NotificationEmailHandler {
  private readonly logger = new Logger(NotificationEmailHandler.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(EMAIL_SENDER) private readonly sender: EmailSender | null,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  async run(ctx: JobContext<{ notificationId: string }>): Promise<{ sent: boolean }> {
    const workspaceId = ctx.operation.workspaceId;
    if (!this.sender) return { sent: false };
    const notification = await this.prisma.notification.findFirst({
      where: { id: ctx.input.notificationId, workspaceId },
    });
    if (!notification || notification.emailedAt || !isType(notification.type)) {
      return { sent: false };
    }
    const type = notification.type;
    const [workspace, member, preference, user] = await Promise.all([
      this.prisma.workspace.findFirst({
        where: { id: workspaceId, deletedAt: null },
        select: { id: true },
      }),
      this.prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId, userId: notification.userId } },
        select: { role: true },
      }),
      this.prisma.notificationPreference.findUnique({
        where: { userId_type: { userId: notification.userId, type } },
        select: { email: true },
      }),
      this.prisma.user.findUnique({
        where: { id: notification.userId },
        select: { email: true },
      }),
    ]);
    if (
      !workspace ||
      !member ||
      !can(member.role, recipientPermission[type]) ||
      !emailWanted(type, preference) ||
      !user
    ) {
      return { sent: false };
    }

    const web = publicWebUrl(this.config).replace(/\/+$/, '');
    const lines = [notification.title, '', notification.body];
    if (notification.link) {
      const url = new URL(`${web}${notification.link}`);
      url.searchParams.set('workspace', workspaceId);
      lines.push('', `Open: ${url.toString()}`);
    }
    lines.push(
      '',
      '—',
      `You get this because email is on for “${notificationTypeInfo[type].label}”.`,
      `Change your notification emails: ${web}/account/notifications`,
    );
    await this.sender.send({
      to: user.email,
      subject: `SpecAgentify: ${notification.title}`,
      text: lines.join('\n'),
    });
    await this.prisma.notification.updateMany({
      where: { id: notification.id, workspaceId, emailedAt: null },
      data: { emailedAt: new Date() },
    });
    this.logger.log({
      event: 'notification.email_sent',
      notificationId: notification.id,
      type,
    });
    return { sent: true };
  }
}
