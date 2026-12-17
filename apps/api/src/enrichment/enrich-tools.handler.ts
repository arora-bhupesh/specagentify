import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@specagentify/database';
import type { z } from 'zod';
import type { AppEnv } from '../config/env';
import { SchemaValidator } from '../execution/schema-validator';
import { NonRetryableJobError, RetryableJobError } from '../jobs/errors';
import { JobHandler, type JobContext } from '../jobs/job-handler.decorator';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { lockProject } from '../projects/lock-project';
import { parseProjectSettings } from '../projects/project.mapper';
import { effectiveTool, lintEffective, qualityScoreOf } from '../tools/effective';
import { enrichToolsJob } from './enrichment-jobs';
import {
  doneMarks,
  enrichableWhere,
  EnrichmentStarter,
  mark,
  notDoneWhere,
} from './enrichment-starter.service';
import { findGaps, setValue } from './layer';
import {
  LLM_CLIENT,
  type LlmClient,
  LlmOutputError,
  type LlmUsage,
} from './llm/llm-client';
import { costMicroUsd } from './llm/llm-config';
import {
  buildUserPrompt,
  MODEL_OUTPUT_JSON_SCHEMA,
  modelOutputSchema,
  SYSTEM_PROMPT,
} from './prompt';
import { bumpAgentConfig, layerColumn } from './proposal-records';
import { buildSuggestions, isAutoAccepted, type SuggestionResult } from './suggestions';

type Input = z.output<typeof enrichToolsJob.input>;

const toolSelect = {
  id: true,
  source: true,
  canonicalName: true,
  wireName: true,
  enabled: true,
  contentHash: true,
  base: true,
  enrichment: true,
  overrides: true,
} satisfies Prisma.ToolSelect;

type Row = Prisma.ToolGetPayload<{ select: typeof toolSelect }>;

/** Well under the broker's 30-minute limit, calls in flight included. */
export const RUN_TIME_MS = 15 * 60_000;
const MAX_TIMEOUTS_IN_A_ROW = 3;
/** Long enough to wait for an import that holds the project's lock. */
const SAVE_OPTIONS = { maxWait: 15_000, timeout: 130_000 };

interface Run {
  ctx: JobContext<Input>;
  workspaceId: string;
  projectId: string;
  model: string;
  done: string[];
  names: string[];
  timeouts: number;
  stats: {
    enriched: number;
    skipped: number;
    failed: number;
    suggestions: number;
    accepted: number;
    dropped: number;
  };
}

/**
 * One AI run (S15): asks the model about each tool's gaps and stores the
 * checked answers as suggestions. Each tool commits on its own, so a retry
 * continues where the last attempt stopped.
 */
@Injectable()
@JobHandler(enrichToolsJob)
export class EnrichToolsHandler {
  private readonly concurrency: number;
  private readonly validator = new SchemaValidator();

  constructor(
    private readonly prisma: PrismaService,
    private readonly starter: EnrichmentStarter,
    private readonly notifications: NotificationsService,
    @Inject(LLM_CLIENT) private readonly llm: LlmClient | null,
    config: ConfigService<AppEnv, true>,
  ) {
    this.concurrency = config.get('LLM_MAX_CONCURRENCY', { infer: true });
  }

  async run(ctx: JobContext<Input>): Promise<Run['stats']> {
    const { workspaceId, projectId } = ctx.operation;
    const settings = this.starter.settings;
    if (!settings || !this.llm) {
      throw new NonRetryableJobError(
        'AI_NOT_CONFIGURED',
        'This server has no AI provider.',
      );
    }
    if (!projectId) throw projectGone();
    const { toolIds, quality } = ctx.input;
    const run: Run = {
      ctx,
      workspaceId,
      projectId,
      model: quality ? settings.qualityModel : settings.fastModel,
      done: doneMarks(settings, quality),
      names: await this.toolNames(workspaceId, projectId),
      timeouts: 0,
      stats: {
        enriched: 0,
        skipped: 0,
        failed: 0,
        suggestions: 0,
        accepted: 0,
        dropped: 0,
      },
    };

    const queue = [...toolIds];
    const stopAt = Date.now() + RUN_TIME_MS;
    let finished = 0;
    let fatal: unknown;
    const work = async (): Promise<void> => {
      while (fatal === undefined && queue.length > 0 && Date.now() < stopAt) {
        const toolId = queue.shift()!;
        try {
          await this.assertMayContinue(run);
          await this.enrich(run, toolId);
          finished += 1;
          await ctx.setProgress(finished, toolIds.length);
        } catch (error) {
          fatal ??= error;
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(this.concurrency, toolIds.length) }, work),
    );
    if (fatal !== undefined) throw fatal as Error;

    if (queue.length > 0) {
      await ctx.once('continue', (tx) =>
        this.starter.enqueue(tx, {
          workspaceId,
          projectId,
          createdById: ctx.operation.createdById,
          parentId: ctx.operation.id,
          toolIds: queue,
          quality,
        }),
      );
    }
    const { enriched, skipped, failed } = run.stats;
    if (failed > 0 && enriched + skipped === 0) {
      throw new NonRetryableJobError(
        'LLM_NO_VALID_OUTPUT',
        'The AI model gave no usable answer for any of the tools.',
      );
    }
    await ctx.once('notify', (tx) => this.notify(tx, run));
    return run.stats;
  }

  /** Checked before every tool, so turning AI off or cancelling works mid-run. */
  private async assertMayContinue({ ctx, workspaceId, projectId }: Run): Promise<void> {
    await ctx.throwIfCancelled();
    if (!(await this.starter.isAllowed(this.prisma, workspaceId))) {
      throw new NonRetryableJobError(
        'AI_NOT_ENABLED',
        'AI suggestions were turned off for this workspace.',
      );
    }
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, workspaceId, deletedAt: null },
      select: { id: true },
    });
    if (!project) throw projectGone();
    if (!(await this.starter.hasBudget(this.prisma, workspaceId))) {
      throw new NonRetryableJobError(
        'AI_BUDGET_EXHAUSTED',
        'This month’s AI budget is used up. It resets on the first day of next month (UTC).',
      );
    }
  }

  private async enrich(run: Run, toolId: string): Promise<void> {
    const { workspaceId, projectId, model, stats } = run;
    const row = await this.prisma.tool.findFirst({
      where: {
        id: toolId,
        workspaceId,
        projectId,
        ...enrichableWhere,
        ...notDoneWhere(run.done),
      },
      select: toolSelect,
    });
    if (!row) {
      stats.skipped += 1;
      return;
    }
    const gaps = findGaps(row, run.ctx.input.quality);
    let result: SuggestionResult = { suggestions: [], dropped: 0 };
    let failed = false;
    if (gaps.length > 0) {
      const request = {
        model,
        system: SYSTEM_PROMPT,
        user: buildUserPrompt(
          effectiveTool(row),
          gaps,
          run.names.filter((name) => name !== row.canonicalName && related(name, row)),
        ),
        schema: MODEL_OUTPUT_JSON_SCHEMA,
      };
      try {
        const answer = await this.llm!.generate(request);
        await this.recordUsage(run, answer);
        run.timeouts = 0;
        const parsed = modelOutputSchema.safeParse(answer.output);
        if (parsed.success) {
          result = buildSuggestions(row, gaps, parsed.data, this.validator);
        } else failed = true;
      } catch (error) {
        if (!(error instanceof LlmOutputError)) throw error;
        await this.recordUsage(run, error.usage);
        failed = true;
        if (error.problem === 'timeout') {
          // Maybe the provider's fault: don't mark the tool as done.
          stats.failed += 1;
          run.timeouts += 1;
          if (run.timeouts >= MAX_TIMEOUTS_IN_A_ROW) {
            throw new RetryableJobError(
              'LLM_UNAVAILABLE',
              'The AI provider stopped answering in time.',
            );
          }
          return;
        }
        run.timeouts = 0;
      }
    }
    const saved = await this.save(run, row, failed ? null : result);
    stats.dropped += result.dropped;
    if (!saved) stats.skipped += 1;
    else if (failed) stats.failed += 1;
    else {
      stats.enriched += 1;
      stats.suggestions += saved.suggestions;
      stats.accepted += saved.accepted;
    }
  }

  /** Null when the tool changed, was finished by another run, or is gone. */
  private save(
    run: Run,
    before: Row,
    /** Null when the model gave nothing usable: only marks the tool as done. */
    result: SuggestionResult | null,
  ): Promise<{ suggestions: number; accepted: number } | null> {
    const { workspaceId, projectId, model } = run;
    return this.prisma.$transaction(async (tx) => {
      const project = await lockProject(tx, workspaceId, projectId);
      if (!project) return null;
      const row = await tx.tool.findFirst({
        where: {
          id: before.id,
          workspaceId,
          projectId,
          contentHash: before.contentHash,
          ...enrichableWhere,
          ...notDoneWhere(run.done),
        },
        select: toolSelect,
      });
      if (!row) return null;
      const scope = { id: row.id, workspaceId, projectId };
      if (!result) {
        await tx.tool.updateMany({ where: scope, data: { enrichedWith: mark(model) } });
        return { suggestions: 0, accepted: 0 };
      }

      // Edits made while the model was running win.
      const open = new Map(
        findGaps(row, run.ctx.input.quality).map((gap) => [gap.field, gap]),
      );
      const suggestions = result.suggestions.flatMap((suggestion) => {
        const gap = open.get(suggestion.field);
        return gap ? [{ ...suggestion, ...gap }] : [];
      });
      const history = await tx.enrichmentProposal.findMany({
        where: { workspaceId, toolId: row.id, status: 'REJECTED' },
        select: { field: true },
        distinct: ['field'],
      });
      const rejected = new Set(history.map((proposal) => proposal.field));
      const mode = parseProjectSettings(project.settings).autoAcceptEnrichment;
      const accepted = suggestions.filter((s) => isAutoAccepted(s, mode, rejected));

      await tx.enrichmentProposal.deleteMany({
        where: { workspaceId, toolId: row.id, status: 'PENDING' },
      });
      const now = new Date();
      if (suggestions.length > 0) {
        await tx.enrichmentProposal.createMany({
          data: suggestions.map((s) => ({
            workspaceId,
            projectId,
            toolId: row.id,
            field: s.field,
            ...(s.before === null ? {} : { before: s.before as Prisma.InputJsonValue }),
            after: s.after as Prisma.InputJsonValue,
            scoreGain: s.scoreGain,
            model,
            operationId: run.ctx.operation.id,
            createdAt: now,
            ...(accepted.includes(s)
              ? { status: 'ACCEPTED' as const, decidedAt: now }
              : {}),
          })),
        });
      }

      const data: Prisma.ToolUpdateManyMutationInput = { enrichedWith: mark(model) };
      if (accepted.length > 0) {
        const base = effectiveTool({ ...row, enrichment: null, overrides: null });
        const layer = accepted.reduce(
          (next, s) => setValue(next, s.field, s.after, base),
          (row.enrichment as Parameters<typeof setValue>[0] | null) ?? {},
        );
        data.enrichment = layerColumn(layer);
        data.qualityScore = qualityScoreOf(
          lintEffective(
            effectiveTool({ ...row, enrichment: layer as Prisma.JsonValue }),
          ),
        );
        await bumpAgentConfig(tx, workspaceId, projectId);
      }
      await tx.tool.updateMany({ where: scope, data });
      return { suggestions: suggestions.length, accepted: accepted.length };
    }, SAVE_OPTIONS);
  }

  /**
   * Adds to the operation right away, whatever happens to the tool. The
   * columns start as NULL, and NULL + n is NULL in SQL: hence COALESCE.
   */
  private async recordUsage(run: Run, usage: LlmUsage): Promise<void> {
    const cost = costMicroUsd(run.model, usage.promptTokens, usage.completionTokens);
    await this.prisma.$executeRaw`
      UPDATE "Operation" SET
        "promptTokens" = COALESCE("promptTokens", 0) + ${usage.promptTokens}::int,
        "completionTokens" = COALESCE("completionTokens", 0) + ${usage.completionTokens}::int,
        "costMicroUsd" = CASE WHEN ${cost}::int IS NULL THEN "costMicroUsd"
          ELSE COALESCE("costMicroUsd", 0) + ${cost}::int END
      WHERE "id" = ${run.ctx.operation.id}::uuid
        AND "workspaceId" = ${run.workspaceId}::uuid`;
  }

  private async toolNames(workspaceId: string, projectId: string): Promise<string[]> {
    const rows = await this.prisma.tool.findMany({
      where: { workspaceId, projectId, ...enrichableWhere },
      select: { canonicalName: true },
      orderBy: { canonicalName: 'asc' },
    });
    return rows.map((row) => row.canonicalName);
  }

  /** Tells whoever started the run that there is something to review. */
  private async notify(tx: Prisma.TransactionClient, run: Run): Promise<void> {
    const { operation } = run.ctx;
    if (!operation.createdById) return;
    const [pending, project] = await Promise.all([
      tx.enrichmentProposal.count({
        where: {
          workspaceId: run.workspaceId,
          operationId: operation.id,
          status: 'PENDING',
        },
      }),
      tx.project.findFirst({
        where: { id: run.projectId, workspaceId: run.workspaceId, deletedAt: null },
        select: { slug: true, name: true },
      }),
    ]);
    if (pending === 0 || !project) return;
    await this.notifications.emit(tx, {
      type: 'enrichment.ready',
      workspaceId: run.workspaceId,
      projectId: run.projectId,
      projectSlug: project.slug,
      projectName: project.name,
      startedById: operation.createdById,
      suggestions: pending,
    });
  }
}

function projectGone(): NonRetryableJobError {
  return new NonRetryableJobError('PROJECT_MISSING', 'The project was deleted.');
}

/** Same resource: `shop.orders.get` and `shop.orders.list`. */
function related(name: string, row: Row): boolean {
  const group = (value: string) => value.slice(0, value.lastIndexOf('.'));
  return group(name) === group(row.canonicalName);
}
