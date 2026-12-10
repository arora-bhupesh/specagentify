import { Controller, HttpCode, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { DemoProject } from '@specagentify/shared';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { DemoProjectService } from './demo-project.service';

@Controller('onboarding')
export class DemoProjectController {
  constructor(private readonly demo: DemoProjectService) {}

  /** Creates (or reuses) the demo project and imports the bundled spec. */
  @RequirePermission('projects:write')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(200)
  @Post('demo-project')
  create(@ActiveWorkspace() workspace: WorkspaceContext): Promise<DemoProject> {
    return this.demo.create(workspace);
  }
}
