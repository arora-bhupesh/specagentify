import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  type NotificationPreferences,
  type NotificationView,
  type Page,
  paginationQuerySchema,
  updateNotificationPreferenceSchema,
} from '@specagentify/shared';
import type { z } from 'zod';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { NotificationInboxService } from './notification-inbox.service';

/**
 * The caller's own alerts (S21). Workspace members only, user sessions only
 * (`@RequirePermission` refuses API keys and OAuth clients).
 */
@Controller()
export class NotificationsController {
  constructor(private readonly inbox: NotificationInboxService) {}

  @RequirePermission('workspace:read')
  @Get('notifications')
  list(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Query(new ZodValidationPipe(paginationQuerySchema))
    query: z.output<typeof paginationQuerySchema>,
  ): Promise<Page<NotificationView>> {
    return this.inbox.list(workspace, query);
  }

  @RequirePermission('workspace:read')
  @Get('notifications/unread-count')
  unreadCount(
    @ActiveWorkspace() workspace: WorkspaceContext,
  ): Promise<{ count: number }> {
    return this.inbox.unreadCount(workspace);
  }

  @RequirePermission('workspace:read')
  @HttpCode(204)
  @Post('notifications/read-all')
  markAllRead(@ActiveWorkspace() workspace: WorkspaceContext): Promise<void> {
    return this.inbox.markAllRead(workspace);
  }

  @RequirePermission('workspace:read')
  @HttpCode(204)
  @Post('notifications/:id/read')
  markRead(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('id') id: string,
  ): Promise<void> {
    return this.inbox.markRead(workspace, id);
  }

  @RequirePermission('workspace:read')
  @Get('notification-preferences')
  preferences(
    @ActiveWorkspace() workspace: WorkspaceContext,
  ): Promise<NotificationPreferences> {
    return this.inbox.preferences(workspace.principal.userId);
  }

  @RequirePermission('workspace:read')
  @Put('notification-preferences/:type')
  setPreference(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('type') type: string,
    @Body(new ZodValidationPipe(updateNotificationPreferenceSchema))
    body: z.output<typeof updateNotificationPreferenceSchema>,
  ): Promise<NotificationPreferences> {
    return this.inbox.setPreference(workspace.principal.userId, type, body.email);
  }
}
