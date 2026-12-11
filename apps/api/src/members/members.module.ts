import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { EmailSenderFactory, emailSenderProvider } from './email-sender';
import { InvitesService } from './invites.service';
import { InviteAcceptController, MembersController } from './members.controller';
import { MembersService } from './members.service';

@Module({
  imports: [JobsModule, WorkspacesModule],
  controllers: [MembersController, InviteAcceptController],
  providers: [MembersService, InvitesService, EmailSenderFactory, emailSenderProvider],
})
export class MembersModule {}
