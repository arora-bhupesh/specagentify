import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  decideProposalsSchema,
  type EnrichmentProposalView,
  type EnrichmentRun,
  type EnrichmentStatus,
  type Page,
  type ProposalDecision,
  proposalListQuerySchema,
  runEnrichmentSchema,
} from '@specagentify/shared';
import type { z } from 'zod';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { EnrichmentService } from './enrichment.service';

/** AI suggestions for a project's tools (S15). */
@Controller('projects/:slug/enrichment')
export class EnrichmentController {
  constructor(private readonly enrichment: EnrichmentService) {}

  @RequirePermission('workspace:read')
  @Get()
  status(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
  ): Promise<EnrichmentStatus> {
    return this.enrichment.status(workspace, slug);
  }

  @RequirePermission('tools:write')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(202)
  @Post('runs')
  run(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Body(new ZodValidationPipe(runEnrichmentSchema))
    body: z.output<typeof runEnrichmentSchema>,
  ): Promise<EnrichmentRun> {
    return this.enrichment.run(workspace, slug, body);
  }

  @RequirePermission('workspace:read')
  @Get('proposals')
  list(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Query(new ZodValidationPipe(proposalListQuerySchema))
    query: z.output<typeof proposalListQuerySchema>,
  ): Promise<Page<EnrichmentProposalView>> {
    return this.enrichment.list(workspace, slug, query);
  }

  @RequirePermission('tools:write')
  @HttpCode(200)
  @Post('proposals/decide')
  decide(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Body(new ZodValidationPipe(decideProposalsSchema))
    body: z.output<typeof decideProposalsSchema>,
  ): Promise<ProposalDecision> {
    return this.enrichment.decide(workspace, slug, body);
  }
}
