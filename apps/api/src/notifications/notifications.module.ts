import { Module } from '@nestjs/common';
import { NotificationInboxService } from './notification-inbox.service';
import { NotificationsController } from './notifications.controller';

/** API side (S21): the bell and the email preferences. */
@Module({
  controllers: [NotificationsController],
  providers: [NotificationInboxService],
})
export class NotificationsModule {}
