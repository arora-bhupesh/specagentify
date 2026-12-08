import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  createEnvironmentSchema,
  type Environment,
  updateEnvironmentSchema,
} from '@specagentify/shared';
import type { z } from 'zod';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { EnvironmentsService } from './environments.service';

@Controller('projects/:slug/environments')
export class EnvironmentsController {
  constructor(private readonly environments: EnvironmentsService) {}

  @RequirePermission('workspace:read')
  @Get()
  async list(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
  ): Promise<{ items: Environment[] }> {
    return { items: await this.environments.list(workspace, slug) };
  }

  @RequirePermission('projects:write')
  @Post()
  create(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Body(new ZodValidationPipe(createEnvironmentSchema))
    body: z.output<typeof createEnvironmentSchema>,
  ): Promise<Environment> {
    return this.environments.create(workspace, slug, body);
  }

  @RequirePermission('projects:write')
  @Patch(':environmentId')
  update(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('environmentId') environmentId: string,
    @Body(new ZodValidationPipe(updateEnvironmentSchema))
    body: z.output<typeof updateEnvironmentSchema>,
  ): Promise<Environment> {
    return this.environments.update(workspace, slug, environmentId, body);
  }

  @RequirePermission('projects:write')
  @Delete(':environmentId')
  @HttpCode(204)
  async remove(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('environmentId') environmentId: string,
  ): Promise<void> {
    await this.environments.remove(workspace, slug, environmentId);
  }
}
