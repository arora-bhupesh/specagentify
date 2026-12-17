import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  createEvalSuiteSchema,
  type EvalEstimate,
  evalEstimateQuerySchema,
  type EvalOverview,
  type EvalRun,
  type EvalRunDetail,
  type EvalStarted,
  type EvalSuite,
  startEvalRunSchema,
  updateEvalSuiteSchema,
} from '@specagentify/shared';
import type { z } from 'zod';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { EvalsService } from './evals.service';

const STARTS = { default: { limit: 10, ttl: 60_000 } };

/** How well an agent uses a project's tools (S17). */
@Controller('projects/:slug/evals')
export class EvalsController {
  constructor(private readonly evals: EvalsService) {}

  @RequirePermission('workspace:read')
  @Get()
  overview(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
  ): Promise<EvalOverview> {
    return this.evals.overview(workspace, slug);
  }

  @RequirePermission('tools:write')
  @Throttle(STARTS)
  @HttpCode(202)
  @Post('starter')
  starter(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
  ): Promise<EvalStarted> {
    return this.evals.writeStarterTasks(workspace, slug);
  }

  @RequirePermission('tools:write')
  @Post('suites')
  create(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Body(new ZodValidationPipe(createEvalSuiteSchema))
    body: z.output<typeof createEvalSuiteSchema>,
  ): Promise<EvalSuite> {
    return this.evals.createSuite(workspace, slug, body);
  }

  @RequirePermission('workspace:read')
  @Get('suites/:suiteId')
  suite(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('suiteId', ParseUUIDPipe) suiteId: string,
  ): Promise<EvalSuite> {
    return this.evals.getSuite(workspace, slug, suiteId);
  }

  @RequirePermission('tools:write')
  @Put('suites/:suiteId')
  update(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('suiteId', ParseUUIDPipe) suiteId: string,
    @Body(new ZodValidationPipe(updateEvalSuiteSchema))
    body: z.output<typeof updateEvalSuiteSchema>,
  ): Promise<EvalSuite> {
    return this.evals.updateSuite(workspace, slug, suiteId, body);
  }

  @RequirePermission('tools:write')
  @HttpCode(204)
  @Delete('suites/:suiteId')
  remove(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('suiteId', ParseUUIDPipe) suiteId: string,
  ): Promise<void> {
    return this.evals.deleteSuite(workspace, slug, suiteId);
  }

  @RequirePermission('workspace:read')
  @Get('suites/:suiteId/estimate')
  estimate(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('suiteId', ParseUUIDPipe) suiteId: string,
    @Query(new ZodValidationPipe(evalEstimateQuerySchema))
    query: z.output<typeof evalEstimateQuerySchema>,
  ): Promise<EvalEstimate> {
    return this.evals.estimate(workspace, slug, suiteId, query);
  }

  @RequirePermission('workspace:read')
  @Get('suites/:suiteId/runs')
  runs(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('suiteId', ParseUUIDPipe) suiteId: string,
  ): Promise<EvalRun[]> {
    return this.evals.listRuns(workspace, slug, suiteId);
  }

  @RequirePermission('tools:write')
  @Throttle(STARTS)
  @HttpCode(202)
  @Post('suites/:suiteId/runs')
  start(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('suiteId', ParseUUIDPipe) suiteId: string,
    @Body(new ZodValidationPipe(startEvalRunSchema))
    body: z.output<typeof startEvalRunSchema>,
  ): Promise<EvalStarted> {
    return this.evals.startRun(workspace, slug, suiteId, body);
  }

  @RequirePermission('workspace:read')
  @Get('runs/:runId')
  run(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('runId', ParseUUIDPipe) runId: string,
  ): Promise<EvalRunDetail> {
    return this.evals.getRun(workspace, slug, runId);
  }
}
