import { Module } from '@nestjs/common';
import { AccountService } from './account.service';
import { WorkspaceExportService } from './workspace-export.service';
import { WorkspaceResolver } from './workspace-resolver.service';
import { SessionController, WorkspacesController } from './workspaces.controller';
import { WorkspacesService } from './workspaces.service';

@Module({
  controllers: [SessionController, WorkspacesController],
  providers: [
    AccountService,
    WorkspacesService,
    WorkspaceResolver,
    WorkspaceExportService,
  ],
  exports: [AccountService, WorkspaceResolver],
})
export class WorkspacesModule {}
