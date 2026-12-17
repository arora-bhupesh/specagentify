import { Injectable } from '@nestjs/common';
import type { EnrichmentProposal, Prisma } from '@specagentify/database';
import {
  type decideProposalsSchema,
  type EnrichmentProposalView,
  type EnrichmentRun,
  type EnrichmentStatus,
  MAX_ENRICHMENT_TOOLS,
  type Page,
  type ProposalDecision,
  type proposalListQuerySchema,
  type ProposalValue,
  type runEnrichmentSchema,
} from '@specagentify/shared';
import type { EnrichmentLayer } from '@specagentify/tool-engine';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { keysetArgs, toPage } from '../common/pagination/keyset';
import { PrismaService } from '../prisma/prisma.service';
import { lockProject } from '../projects/lock-project';
import {
  projectNotFound,
  ProjectAccessService,
} from '../projects/project-access.service';
import { effectiveTool, lintEffective, qualityScoreOf } from '../tools/effective';
import {
  doneMarks,
  enrichableWhere,
  EnrichmentStarter,
  notDoneWhere,
} from './enrichment-starter.service';
import { findGaps, getValue, sameValue, setValue } from './layer';
import { costMicroUsd } from './llm/llm-config';
import { bumpAgentConfig, layerColumn } from './proposal-records';

/** Typical tokens per tool, for the estimate shown before a run. */
const PROMPT_TOKENS_PER_TOOL = 1_500;
const COMPLETION_TOKENS_PER_TOOL = 700;
const DECIDE_TIMEOUT_MS = 20_000;

const ACTIVE = ['QUEUED', 'RUNNING'] as const;

/** AI suggestions for a project: status, starting runs, review (S15). */
@Injectable()
export class EnrichmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly starter: EnrichmentStarter,
    private readonly audit: AuditService,
  ) {}

  async status(context: WorkspaceContext, slug: string): Promise<EnrichmentStatus> {
    const project = await this.access.requireProject(context, slug);
    const { workspaceId } = context;
    const settings = this.starter.settings;
    const scope = { workspaceId, projectId: project.id };
    const estimate = async (model: string, quality: boolean) => {
      const tools = await this.prisma.tool.count({
        where: {
          ...scope,
          ...enrichableWhere,
          ...notDoneWhere(doneMarks(settings!, quality)),
        },
      });
      return {
        model,
        tools,
        costPerToolMicroUsd: costMicroUsd(
          model,
          PROMPT_TOKENS_PER_TOOL,
          COMPLETION_TOKENS_PER_TOOL,
        ),
      };
    };
    const [enabled, used, pending, fast, quality] = await Promise.all([
      this.starter.isAllowed(this.prisma, workspaceId),
      this.starter.usedTokens(this.prisma, workspaceId),
      this.prisma.enrichmentProposal.count({ where: { ...scope, status: 'PENDING' } }),
      settings ? estimate(settings.fastModel, false) : null,
      settings ? estimate(settings.qualityModel, true) : null,
    ]);
    return {
      configured: settings !== null,
      enabled,
      provider: settings?.provider ?? null,
      fast,
      quality,
      budget: { used, limit: this.starter.monthlyBudget },
      pending,
    };
  }

  async run(
    context: WorkspaceContext,
    slug: string,
    input: z.output<typeof runEnrichmentSchema>,
  ): Promise<EnrichmentRun> {
    const project = await this.access.requireProject(context, slug, 'tools:write');
    const { workspaceId } = context;
    const settings = this.starter.settings;
    if (!settings) throw new AppException('AI_NOT_CONFIGURED');
    return this.prisma.$transaction(async (tx) => {
      // Under the lock, two clicks can't both see "nothing running".
      if (!(await lockProject(tx, workspaceId, project.id))) throw projectNotFound();
      if (!(await this.starter.isAllowed(tx, workspaceId))) {
        throw new AppException('AI_NOT_ENABLED');
      }
      if (!(await this.starter.hasBudget(tx, workspaceId))) {
        throw new AppException('AI_BUDGET_EXHAUSTED');
      }
      const active = await tx.operation.findFirst({
        where: {
          workspaceId,
          projectId: project.id,
          type: 'SCHEMA_ENRICHMENT',
          status: { in: [...ACTIVE] },
        },
        select: { id: true },
      });
      if (active) throw new AppException('ENRICHMENT_IN_PROGRESS');

      const scope = { workspaceId, projectId: project.id, ...enrichableWhere };
      const tools = await tx.tool.findMany({
        where: {
          ...scope,
          ...(input.toolIds
            ? { id: { in: input.toolIds } }
            : notDoneWhere(doneMarks(settings, input.quality))),
        },
        select: { id: true },
        orderBy: { canonicalName: 'asc' },
        take: MAX_ENRICHMENT_TOOLS,
      });
      if (tools.length === 0) throw new AppException('NOTHING_TO_ENRICH');
      const toolIds = tools.map((tool) => tool.id);
      if (input.toolIds) {
        // Chosen by hand means "try again", even if a run already covered them.
        await tx.tool.updateMany({
          where: { ...scope, id: { in: toolIds } },
          data: { enrichedWith: null },
        });
      }
      const operation = await this.starter.enqueue(tx, {
        workspaceId,
        projectId: project.id,
        createdById: context.principal.userId,
        toolIds,
        quality: input.quality,
      });
      await this.audit.record(
        {
          action: 'enrichment.started',
          workspaceId,
          target: { type: 'Project', id: project.id },
          metadata: { tools: toolIds.length, quality: input.quality },
        },
        tx,
      );
      return { operationId: operation.id, tools: toolIds.length };
    });
  }

  /** Newest first; a tool's suggestions share a timestamp and stay together. */
  async list(
    context: WorkspaceContext,
    slug: string,
    query: z.output<typeof proposalListQuerySchema>,
  ): Promise<Page<EnrichmentProposalView>> {
    const project = await this.access.requireProject(context, slug);
    const page = keysetArgs({
      sortField: 'createdAt',
      direction: 'desc',
      limit: query.limit,
      cursor: query.cursor,
    });
    const rows = await this.prisma.enrichmentProposal.findMany({
      where: {
        workspaceId: context.workspaceId,
        projectId: project.id,
        status: query.status,
        ...(query.toolId ? { toolId: query.toolId } : {}),
        ...(page.where
          ? { AND: [page.where as Prisma.EnrichmentProposalWhereInput] }
          : {}),
      },
      include: { tool: { select: { wireName: true } } },
      orderBy: page.orderBy as Prisma.EnrichmentProposalOrderByWithRelationInput[],
      take: page.take,
    });
    const result = toPage(rows, query.limit, (row) => row.createdAt);
    return { items: result.items.map(toView), nextCursor: result.nextCursor };
  }

  async decide(
    context: WorkspaceContext,
    slug: string,
    input: z.output<typeof decideProposalsSchema>,
  ): Promise<ProposalDecision> {
    const project = await this.access.requireProject(context, slug, 'tools:write');
    const { workspaceId } = context;
    return this.prisma.$transaction(
      async (tx) => {
        if (!(await lockProject(tx, workspaceId, project.id))) throw projectNotFound();
        const proposals = await tx.enrichmentProposal.findMany({
          where: {
            workspaceId,
            projectId: project.id,
            id: { in: input.ids },
            status: {
              in: input.decision === 'accept' ? ['PENDING'] : ['PENDING', 'ACCEPTED'],
            },
          },
          include: { tool: true },
          orderBy: [{ toolId: 'asc' }, { id: 'asc' }],
        });
        const byTool = new Map<string, typeof proposals>();
        for (const proposal of proposals) {
          byTool.set(proposal.toolId, [
            ...(byTool.get(proposal.toolId) ?? []),
            proposal,
          ]);
        }

        const accepted: string[] = [];
        const rejected: string[] = [];
        const stale: string[] = [];
        let toolsChanged = false;
        for (const group of byTool.values()) {
          const tool = group[0]!.tool;
          const base = effectiveTool({ ...tool, enrichment: null, overrides: null });
          const current = (tool.enrichment as EnrichmentLayer | null) ?? {};
          let layer = current;
          const open = new Set(findGaps(tool, true).map((gap) => gap.field));
          for (const proposal of group) {
            const { id, field } = proposal;
            const after = proposal.after as ProposalValue;
            if (input.decision === 'accept') {
              if (!open.has(field)) {
                stale.push(id);
                continue;
              }
              // An earlier accepted value for this field is now replaced.
              await tx.enrichmentProposal.updateMany({
                where: { workspaceId, toolId: tool.id, field, status: 'ACCEPTED' },
                data: { status: 'STALE' },
              });
              layer = setValue(layer, field, after, base);
              accepted.push(id);
            } else if (proposal.status === 'PENDING') {
              rejected.push(id);
            } else if (sameValue(getValue(layer, field), after)) {
              layer = setValue(layer, field, null, base);
              rejected.push(id);
            } else {
              // Undo of something that isn't on the tool any more.
              stale.push(id);
            }
          }
          if (layer === current) continue;
          toolsChanged = true;
          await tx.tool.updateMany({
            where: { id: tool.id, workspaceId, projectId: project.id },
            data: {
              enrichment: layerColumn(layer),
              qualityScore: qualityScoreOf(
                lintEffective(
                  effectiveTool({ ...tool, enrichment: layer as Prisma.JsonValue }),
                ),
              ),
            },
          });
        }

        const decided = {
          decidedAt: new Date(),
          decidedById: context.principal.userId,
        };
        for (const [status, ids] of [
          ['ACCEPTED', accepted],
          ['REJECTED', rejected],
          ['STALE', stale],
        ] as const) {
          if (ids.length === 0) continue;
          await tx.enrichmentProposal.updateMany({
            where: { workspaceId, id: { in: ids } },
            data: { status, ...decided },
          });
        }
        if (toolsChanged) await bumpAgentConfig(tx, workspaceId, project.id);
        const counts = {
          accepted: accepted.length,
          rejected: rejected.length,
          stale: stale.length,
        };
        if (proposals.length > 0) {
          await this.audit.record(
            {
              action: 'enrichment.proposals_decided',
              workspaceId,
              target: { type: 'Project', id: project.id },
              metadata: { decision: input.decision, ...counts },
            },
            tx,
          );
        }
        return counts;
      },
      { timeout: DECIDE_TIMEOUT_MS },
    );
  }
}

function toView(
  row: EnrichmentProposal & { tool: { wireName: string } },
): EnrichmentProposalView {
  return {
    id: row.id,
    toolId: row.toolId,
    toolName: row.tool.wireName,
    field: row.field,
    before: (row.before as ProposalValue | null) ?? null,
    after: row.after as ProposalValue,
    status: row.status,
    scoreGain: row.scoreGain,
    model: row.model,
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
  };
}
