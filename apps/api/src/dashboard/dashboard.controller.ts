import { Controller, Get } from '@nestjs/common';
import type { Dashboard } from '@specagentify/shared';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { DashboardService } from './dashboard.service';

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  /** First-run checklist and "needs attention" counts for the home page. */
  @RequirePermission('workspace:read')
  @Get()
  get(@ActiveWorkspace() workspace: WorkspaceContext): Promise<Dashboard> {
    return this.dashboard.get(workspace);
  }
}
