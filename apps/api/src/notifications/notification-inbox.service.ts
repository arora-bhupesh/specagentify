import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  type NotificationPreferences,
  type NotificationType,
  notificationTypeInfo,
  notificationTypes,
  type NotificationView,
  type Page,
  type PaginationQuery,
  UNREAD_COUNT_CAP,
} from '@specagentify/shared';
import type { Notification, Prisma } from '@specagentify/database';
import { z } from 'zod';
import type { WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { keysetArgs, toPage } from '../common/pagination/keyset';
import type { AppEnv } from '../config/env';
import { emailProvider } from '../members/email-sender';
import { PrismaService } from '../prisma/prisma.service';
import { emailWanted } from './notification-templates';

const notFound = () =>
  new AppException('NOT_FOUND', { message: 'Notification not found' });
const uuid = z.uuid();

function view(row: Notification): NotificationView {
  return {
    id: row.id,
    type: row.type as NotificationType,
    title: row.title,
    body: row.body,
    link: row.link,
    readAt: row.readAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The signed-in person's own notifications in the active workspace (S21). */
@Injectable()
export class NotificationInboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  private own(context: WorkspaceContext): Prisma.NotificationWhereInput {
    return {
      workspaceId: context.workspaceId,
      userId: context.principal.userId,
      type: { in: [...notificationTypes] },
    };
  }

  async list(
    context: WorkspaceContext,
    query: PaginationQuery,
  ): Promise<Page<NotificationView>> {
    const page = keysetArgs({
      sortField: 'createdAt',
      direction: 'desc',
      limit: query.limit,
      cursor: query.cursor,
    });
    const rows = await this.prisma.notification.findMany({
      where: {
        ...this.own(context),
        workspaceId: context.workspaceId,
        ...(page.where ? { AND: [page.where as Prisma.NotificationWhereInput] } : {}),
      },
      orderBy: page.orderBy as Prisma.NotificationOrderByWithRelationInput[],
      take: page.take,
    });
    const result = toPage(rows, query.limit, (row) => row.createdAt);
    return { items: result.items.map(view), nextCursor: result.nextCursor };
  }

  async unreadCount(context: WorkspaceContext): Promise<{ count: number }> {
    const rows = await this.prisma.notification.findMany({
      where: { ...this.own(context), workspaceId: context.workspaceId, readAt: null },
      select: { id: true },
      take: UNREAD_COUNT_CAP,
    });
    return { count: rows.length };
  }

  async markRead(context: WorkspaceContext, id: string): Promise<void> {
    if (!uuid.safeParse(id).success) throw notFound();
    const found = await this.prisma.notification.findFirst({
      where: { ...this.own(context), workspaceId: context.workspaceId, id },
      select: { id: true, readAt: true },
    });
    if (!found) throw notFound();
    if (found.readAt) return;
    await this.prisma.notification.updateMany({
      where: { workspaceId: context.workspaceId, id, readAt: null },
      data: { readAt: new Date() },
    });
  }

  async markAllRead(context: WorkspaceContext): Promise<void> {
    await this.prisma.notification.updateMany({
      where: { ...this.own(context), workspaceId: context.workspaceId, readAt: null },
      data: { readAt: new Date() },
    });
  }

  /** Email choices are per person, shared by all their workspaces. */
  async preferences(userId: string): Promise<NotificationPreferences> {
    const saved = await this.prisma.notificationPreference.findMany({
      where: { userId },
      select: { type: true, email: true },
    });
    const byType = new Map(saved.map((pref) => [pref.type, pref]));
    return {
      emailAvailable: emailProvider(this.config) !== 'none',
      items: notificationTypes.map((type) => ({
        type,
        label: notificationTypeInfo[type].label,
        description: notificationTypeInfo[type].description,
        email: emailWanted(type, byType.get(type)),
      })),
    };
  }

  async setPreference(
    userId: string,
    rawType: string,
    email: boolean,
  ): Promise<NotificationPreferences> {
    if (!(notificationTypes as readonly string[]).includes(rawType)) {
      throw new AppException('NOT_FOUND', { message: 'Unknown notification type' });
    }
    await this.prisma.notificationPreference.upsert({
      where: { userId_type: { userId, type: rawType } },
      create: { userId, type: rawType, email },
      update: { email },
    });
    return this.preferences(userId);
  }
}
