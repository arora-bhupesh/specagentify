import { Module } from '@nestjs/common';
import { EmailSenderFactory, emailSenderProvider } from './email-sender';
import { InviteEmailHandler } from './invite-email.handler';

/** Worker-side: sends invite emails (registered in main.worker.ts). */
@Module({
  providers: [EmailSenderFactory, emailSenderProvider, InviteEmailHandler],
})
export class MemberJobsModule {}
