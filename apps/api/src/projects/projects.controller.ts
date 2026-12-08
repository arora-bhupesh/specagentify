import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  changeProjectSlugSchema,
  createProjectSchema,
  type Page,
  type Project,
  type ProjectDetail,
  projectListQuerySchema,
  updateProjectSchema,
} from '@specagentify/shared';
import type { z } from 'zod';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { Idempotent } from '../common/idempotency/idempotent.decorator';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { ProjectsService } from './projects.service';

@Controller('projects')
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @RequirePermission('workspace:read')
  @Get()
  list(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Query(new ZodValidationPipe(projectListQuerySchema))
    query: z.output<typeof projectListQuerySchema>,
  ): Promise<Page<Project>> {
    return this.projects.list(workspace, query);
  }

  /** Declared before `:slug` (`trash` is a reserved slug). */
  @RequirePermission('workspace:read')
  @Get('trash')
  async trash(
    @ActiveWorkspace() workspace: WorkspaceContext,
  ): Promise<{ items: Project[] }> {
    return { items: await this.projects.trash(workspace) };
  }

  @RequirePermission('projects:write')
  @Idempotent({ required: false })
  @Post()
  create(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Body(new ZodValidationPipe(createProjectSchema))
    body: z.output<typeof createProjectSchema>,
  ): Promise<ProjectDetail> {
    return this.projects.create(workspace, body);
  }

  @RequirePermission('workspace:read')
  @Get(':slug')
  get(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
  ): Promise<ProjectDetail> {
    return this.projects.get(workspace, slug);
  }

  @RequirePermission('projects:write')
  @Patch(':slug')
  update(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Body(new ZodValidationPipe(updateProjectSchema))
    body: z.output<typeof updateProjectSchema>,
  ): Promise<ProjectDetail> {
    return this.projects.update(workspace, slug, body);
  }

  /** Soft delete; the response carries `restorableUntil` for the undo toast. */
  @RequirePermission('projects:write')
  @Delete(':slug')
  remove(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
  ): Promise<Project> {
    return this.projects.remove(workspace, slug);
  }

  @RequirePermission('projects:write')
  @Post(':slug/restore')
  restore(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
  ): Promise<ProjectDetail> {
    return this.projects.restore(workspace, slug);
  }

  @RequirePermission('projects:write')
  @Post(':slug/change-slug')
  changeSlug(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Body(new ZodValidationPipe(changeProjectSlugSchema))
    body: z.output<typeof changeProjectSlugSchema>,
  ): Promise<ProjectDetail> {
    return this.projects.changeSlug(workspace, slug, body);
  }
}
