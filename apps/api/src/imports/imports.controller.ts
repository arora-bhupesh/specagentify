import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  commitImportSchema,
  type ImportPreview,
  type Operation,
  previewImportSchema,
  type SpecImport,
} from '@specagentify/shared';
import type { z } from 'zod';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { Idempotent } from '../common/idempotency/idempotent.decorator';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { ImportsService } from './imports.service';

@Controller('projects/:slug/imports')
export class ImportsController {
  constructor(private readonly imports: ImportsService) {}

  @RequirePermission('workspace:read')
  @Get()
  async history(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
  ): Promise<{ items: SpecImport[] }> {
    return { items: await this.imports.history(workspace, slug) };
  }

  /** Synchronous: loads, validates and diffs the spec; nothing changes yet. */
  @RequirePermission('import:run')
  @HttpCode(200)
  @Post('preview')
  preview(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Body(new ZodValidationPipe(previewImportSchema))
    body: z.output<typeof previewImportSchema>,
  ): Promise<ImportPreview> {
    return this.imports.preview(workspace, slug, body.source);
  }

  /** Queues the import; follow the returned operation. */
  @RequirePermission('import:run')
  @Idempotent()
  @HttpCode(202)
  @Post(':previewId/commit')
  commit(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('previewId') previewId: string,
    @Body(new ZodValidationPipe(commitImportSchema))
    body: z.output<typeof commitImportSchema>,
  ): Promise<Operation> {
    return this.imports.commit(workspace, slug, previewId, body);
  }
}
