import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module';
import { NotificationScanService } from './notification-scan.service';
import { NotificationsService } from './notifications.service';

/** Emitting alerts (S21): used by sources in the API and the worker. */
@Module({
  imports: [JobsModule],
  providers: [NotificationsService, NotificationScanService],
  exports: [NotificationsService, NotificationScanService],
})
export class NotificationsCoreModule {}
