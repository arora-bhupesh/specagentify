import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  createHookSchema,
  type Hook,
  hookDryRunSchema,
  type HookDryRunResult,
  hookListQuerySchema,
  updateHookSchema,
} from '@specagentify/shared';
import type { z } from 'zod';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { HooksService } from './hooks.service';

/** Hooks: declarative request/response transforms (S14). */
@Controller('hooks')
export class HooksController {
  constructor(private readonly hooks: HooksService) {}

  @RequirePermission('workspace:read')
  @Get()
  list(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Query(new ZodValidationPipe(hookListQuerySchema))
    query: z.output<typeof hookListQuerySchema>,
  ): Promise<Hook[]> {
    return this.hooks.list(workspace, query);
  }

  @RequirePermission('hooks:write')
  @Post()
  create(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Body(new ZodValidationPipe(createHookSchema))
    body: z.output<typeof createHookSchema>,
  ): Promise<Hook> {
    return this.hooks.create(workspace, body);
  }

  /** Steps applied to a sample; nothing saved. Declared before `:id`. */
  @RequirePermission('workspace:read')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @HttpCode(200)
  @Post('dry-run')
  dryRun(
    @Body(new ZodValidationPipe(hookDryRunSchema))
    body: z.output<typeof hookDryRunSchema>,
  ): HookDryRunResult {
    return this.hooks.dryRun(body.phase, body.steps, body.sample);
  }

  @RequirePermission('hooks:write')
  @Patch(':id')
  update(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateHookSchema))
    body: z.output<typeof updateHookSchema>,
  ): Promise<Hook> {
    return this.hooks.update(workspace, id, body);
  }

  @RequirePermission('hooks:write')
  @HttpCode(204)
  @Delete(':id')
  async remove(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('id') id: string,
  ): Promise<void> {
    await this.hooks.remove(workspace, id);
  }
}
