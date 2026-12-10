import { Readable } from 'node:stream';
import { Controller, Get, Param, Query, Res, StreamableFile } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  type ActivityDetail,
  activityExportQuerySchema,
  type ActivityItem,
  activityQuerySchema,
  type ActivityStats,
  activityStatsQuerySchema,
  type Page,
} from '@specagentify/shared';
import type { Response } from 'express';
import type { z } from 'zod';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { ActivityService } from './activity.service';

@Controller('activity')
export class ActivityController {
  constructor(private readonly activity: ActivityService) {}

  @RequirePermission('activity:read')
  @Get()
  list(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Query(new ZodValidationPipe(activityQuerySchema))
    query: z.output<typeof activityQuerySchema>,
  ): Promise<Page<ActivityItem>> {
    return this.activity.list(workspace, query);
  }

  /**
   * Streamed download of the filtered metadata. Errors after the first byte
   * can't become JSON errors: the download just ends early.
   */
  @RequirePermission('activity:read')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get('export')
  async export(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Query(new ZodValidationPipe(activityExportQuerySchema))
    query: z.output<typeof activityExportQuerySchema>,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const generator = this.activity.export(workspace, query);
    // Pull the first chunk now so filter errors (unknown project) are still
    // normal JSON errors.
    const first = await generator.next();
    response.setHeader('Cache-Control', 'no-store');
    const stream = Readable.from(
      (async function* () {
        if (!first.done) yield first.value;
        yield* generator;
      })(),
    );
    return new StreamableFile(stream, {
      type: query.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json',
      disposition: `attachment; filename="activity.${query.format}"`,
    });
  }

  @RequirePermission('activity:read')
  @Get('stats')
  stats(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Query(new ZodValidationPipe(activityStatsQuerySchema))
    query: z.output<typeof activityStatsQuerySchema>,
  ): Promise<ActivityStats> {
    return this.activity.stats(workspace, query);
  }

  @RequirePermission('activity:read')
  @Get(':id')
  get(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('id') id: string,
  ): Promise<ActivityDetail> {
    return this.activity.get(workspace, id);
  }
}
