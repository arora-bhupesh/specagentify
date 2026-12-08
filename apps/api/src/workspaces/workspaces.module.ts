import { Module } from '@nestjs/common';
import { AccountService } from './account.service';
import { WorkspaceResolver } from './workspace-resolver.service';
import { SessionController, WorkspacesController } from './workspaces.controller';
import { WorkspacesService } from './workspaces.service';

@Module({
  controllers: [SessionController, WorkspacesController],
  providers: [AccountService, WorkspacesService, WorkspaceResolver],
  exports: [AccountService, WorkspaceResolver],
})
export class WorkspacesModule {}
