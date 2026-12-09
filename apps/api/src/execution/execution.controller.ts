import { Body, Controller, HttpCode, Param, Post, Req } from '@nestjs/common';
import { type ExecutionResult, executeToolRequestSchema } from '@specagentify/shared';
import type { z } from 'zod';
import type { AuthenticatedRequest } from '../auth/principal';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { ProjectAccessService } from '../projects/project-access.service';
import { ExecutionService } from './execution.service';

/**
 * The console's "Try it": the same pipeline agents use. Editors and up only:
 * a call goes out with the project's stored credentials.
 */
@Controller('projects/:slug/tools/:toolId')
export class ExecutionController {
  constructor(
    private readonly execution: ExecutionService,
    private readonly access: ProjectAccessService,
  ) {}

  @RequirePermission('tools:write')
  @HttpCode(200)
  @Post('execute')
  async execute(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('toolId') toolId: string,
    @Body(new ZodValidationPipe(executeToolRequestSchema))
    body: z.output<typeof executeToolRequestSchema>,
    @Req() request: AuthenticatedRequest,
  ): Promise<ExecutionResult> {
    const project = await this.access.requireProject(workspace, slug, 'tools:write');
    return this.execution.execute({
      caller: 'console',
      principal: workspace.principal,
      workspaceId: workspace.workspaceId,
      projectId: project.id,
      toolId,
      args: body.args,
      ...(body.environmentId ? { environmentId: body.environmentId } : {}),
      ...(body.confirmed !== undefined ? { confirmed: body.confirmed } : {}),
      ...(request.id ? { requestId: request.id } : {}),
    });
  }
}
