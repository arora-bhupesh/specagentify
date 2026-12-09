import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  bulkToolActionSchema,
  type BulkToolResult,
  manualToolDefinitionSchema,
  type Page,
  type ToolDetail,
  toolListQuerySchema,
  type ToolSummary,
  updateManualToolSchema,
  updateToolSchema,
} from '@specagentify/shared';
import type { z } from 'zod';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { ToolsService } from './tools.service';

@Controller('projects/:slug/tools')
export class ToolsController {
  constructor(private readonly tools: ToolsService) {}

  @RequirePermission('workspace:read')
  @Get()
  list(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Query(new ZodValidationPipe(toolListQuerySchema))
    query: z.output<typeof toolListQuerySchema>,
  ): Promise<Page<ToolSummary>> {
    return this.tools.list(workspace, slug, query);
  }

  /** Declared before `:toolId`. */
  @RequirePermission('tools:write')
  @HttpCode(200)
  @Post('bulk')
  bulk(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Body(new ZodValidationPipe(bulkToolActionSchema))
    body: z.output<typeof bulkToolActionSchema>,
  ): Promise<BulkToolResult> {
    return this.tools.bulk(workspace, slug, body);
  }

  @RequirePermission('tools:write')
  @Post('manual')
  createManual(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Body(new ZodValidationPipe(manualToolDefinitionSchema))
    body: z.output<typeof manualToolDefinitionSchema>,
  ): Promise<ToolDetail> {
    return this.tools.createManual(workspace, slug, body);
  }

  @RequirePermission('workspace:read')
  @Get(':toolId')
  get(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('toolId') toolId: string,
  ): Promise<ToolDetail> {
    return this.tools.get(workspace, slug, toolId);
  }

  @RequirePermission('tools:write')
  @Patch(':toolId')
  update(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('toolId') toolId: string,
    @Body(new ZodValidationPipe(updateToolSchema))
    body: z.output<typeof updateToolSchema>,
  ): Promise<ToolDetail> {
    return this.tools.update(workspace, slug, toolId, body);
  }

  @RequirePermission('tools:write')
  @Put(':toolId/manual')
  updateManual(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('toolId') toolId: string,
    @Body(new ZodValidationPipe(updateManualToolSchema))
    body: z.output<typeof updateManualToolSchema>,
  ): Promise<ToolDetail> {
    return this.tools.updateManual(workspace, slug, toolId, body);
  }

  @RequirePermission('tools:write')
  @HttpCode(204)
  @Delete(':toolId')
  remove(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('toolId') toolId: string,
  ): Promise<void> {
    return this.tools.remove(workspace, slug, toolId);
  }
}
