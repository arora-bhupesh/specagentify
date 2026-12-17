import { Module } from '@nestjs/common';
import { EmailSenderFactory, emailSenderProvider } from '../members/email-sender';
import { NotificationEmailHandler } from './notification-email.handler';

/** Worker-side (S21): sends alert emails (registered in main.worker.ts). */
@Module({
  providers: [EmailSenderFactory, emailSenderProvider, NotificationEmailHandler],
})
export class NotificationJobsModule {}
