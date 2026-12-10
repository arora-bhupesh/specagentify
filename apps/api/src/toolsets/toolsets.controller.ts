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
  createToolsetSchema,
  type Toolset,
  type ToolsetPreviewResult,
  toolsetPreviewSchema,
  updateToolsetSchema,
} from '@specagentify/shared';
import type { z } from 'zod';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { ToolsetsService } from './toolsets.service';

@Controller('projects/:slug/toolsets')
export class ToolsetsController {
  constructor(private readonly toolsets: ToolsetsService) {}

  @RequirePermission('workspace:read')
  @Get()
  list(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
  ): Promise<Toolset[]> {
    return this.toolsets.list(workspace, slug);
  }

  @RequirePermission('tools:write')
  @Post()
  create(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Body(new ZodValidationPipe(createToolsetSchema))
    body: z.output<typeof createToolsetSchema>,
  ): Promise<Toolset> {
    return this.toolsets.create(workspace, slug, body);
  }

  /** Builder preview, nothing saved. Declared before `:toolsetSlug`. */
  @RequirePermission('workspace:read')
  @HttpCode(200)
  @Post('preview')
  preview(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Body(new ZodValidationPipe(toolsetPreviewSchema))
    body: z.output<typeof toolsetPreviewSchema>,
  ): Promise<ToolsetPreviewResult> {
    return this.toolsets.preview(workspace, slug, body);
  }

  @RequirePermission('workspace:read')
  @Get(':toolsetSlug')
  get(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('toolsetSlug') toolsetSlug: string,
  ): Promise<Toolset> {
    return this.toolsets.get(workspace, slug, toolsetSlug);
  }

  @RequirePermission('tools:write')
  @Patch(':toolsetSlug')
  update(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('toolsetSlug') toolsetSlug: string,
    @Body(new ZodValidationPipe(updateToolsetSchema))
    body: z.output<typeof updateToolsetSchema>,
  ): Promise<Toolset> {
    return this.toolsets.update(workspace, slug, toolsetSlug, body);
  }

  @RequirePermission('tools:write')
  @HttpCode(204)
  @Delete(':toolsetSlug')
  async remove(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('toolsetSlug') toolsetSlug: string,
  ): Promise<void> {
    await this.toolsets.remove(workspace, slug, toolsetSlug);
  }
}
