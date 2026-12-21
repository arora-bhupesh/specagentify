import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  EvalRun as EvalRunRow,
  EvalSuite as EvalSuiteRow,
  Operation,
  Prisma,
} from '@specagentify/database';
import {
  type createEvalSuiteSchema,
  type EvalEstimate,
  type evalEstimateQuerySchema,
  evalMetricsSchema,
  type EvalOverview,
  type EvalRun,
  type EvalRunDetail,
  type EvalRunStatus,
  type EvalStarted,
  type EvalSuite,
  evalTaskResultSchema,
  evalTasksSchema,
  MAX_EVAL_SUITES,
  MAX_EVAL_TOOLS,
  type startEvalRunSchema,
  type updateEvalSuiteSchema,
} from '@specagentify/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { AiUsage } from '../enrichment/llm/ai-usage.service';
import {
  budgetedPromptTokens,
  costMicroUsd,
  type LlmSettings,
} from '../enrichment/llm/llm-config';
import { type JobTx, OutboxService } from '../jobs/outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { lockProject } from '../projects/lock-project';
import {
  projectNotFound,
  ProjectAccessService,
} from '../projects/project-access.service';
import { effectiveSettings } from '../workspaces/workspace-settings';
import { evalRunJob, evalTasksJob } from './eval-jobs';
import { type EvalSetup, EvalTools } from './eval-tools.service';

const RUNS_SHOWN = 50;
/** For the estimate: find something, then act on it. */
const REQUESTS_PER_TASK = 2;
const PROMPT_TOKENS_PER_REQUEST = 500;
const COMPLETION_TOKENS_PER_REQUEST = 300;
/** Shorter prompts aren't cached by every model. */
const MIN_CACHED_TOKENS = 4_096;

const runInclude = {
  _count: { select: { results: true } },
} satisfies Prisma.EvalRunInclude;
/** The copied tasks can be large; only a run's own page needs them. */
const runOmit = { tasks: true } satisfies Prisma.EvalRunOmit;

type RunRow = Omit<EvalRunRow, 'tasks'> & { _count: { results: number } };
type OperationState = Pick<Operation, 'id' | 'status' | 'errorMessage'>;

/** Suites, runs and what starting one needs (S17). */
@Injectable()
export class EvalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly tools: EvalTools,
    private readonly ai: AiUsage,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
  ) {}

  async overview(context: WorkspaceContext, slug: string): Promise<EvalOverview> {
    const scope = await this.scope(context, slug);
    const { workspaceId } = scope;
    const [workspace, used, suites] = await Promise.all([
      this.prisma.workspace.findUniqueOrThrow({
        where: { id: workspaceId },
        select: { settings: true },
      }),
      this.ai.usedTokens(this.prisma, workspaceId),
      this.prisma.evalSuite.findMany({
        where: scope,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: {
          runs: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            include: runInclude,
            omit: runOmit,
          },
        },
      }),
    ]);
    const runs = await this.views(
      workspaceId,
      suites.flatMap((suite) => suite.runs),
    );
    const lastRun = new Map(runs.map((run) => [run.suiteId, run]));
    const settings = effectiveSettings(workspace.settings);
    const provider = this.ai.settings;
    return {
      configured: provider !== null,
      enabled: settings.aiEnrichment,
      liveAllowed: settings.aiLiveEvals,
      provider: provider?.provider ?? null,
      models: provider
        ? { fast: provider.fastModel, quality: provider.qualityModel }
        : null,
      budget: { used, limit: this.ai.monthlyBudget },
      suites: suites.map((suite) => ({
        id: suite.id,
        name: suite.name,
        taskCount: (suite.tasks as unknown[]).length,
        updatedAt: suite.updatedAt.toISOString(),
        lastRun: lastRun.get(suite.id) ?? null,
      })),
    };
  }

  /* ---------------------------------------------------------------- suites */

  async getSuite(
    context: WorkspaceContext,
    slug: string,
    suiteId: string,
  ): Promise<EvalSuite> {
    return toSuiteView(
      await this.requireSuite(await this.scope(context, slug), suiteId),
    );
  }

  async createSuite(
    context: WorkspaceContext,
    slug: string,
    input: z.output<typeof createEvalSuiteSchema>,
  ): Promise<EvalSuite> {
    const scope = await this.scope(context, slug, 'tools:write');
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, scope);
      const count = await tx.evalSuite.count({ where: scope });
      if (count >= MAX_EVAL_SUITES) throw new AppException('EVAL_SUITE_LIMIT');
      const suite = await tx.evalSuite.create({
        data: { ...scope, ...input, createdById: context.principal.userId },
      });
      await this.record(tx, context, 'eval_suite.created', suite.id, {
        name: suite.name,
        tasks: input.tasks.length,
      });
      return toSuiteView(suite);
    });
  }

  async updateSuite(
    context: WorkspaceContext,
    slug: string,
    suiteId: string,
    { version, ...input }: z.output<typeof updateEvalSuiteSchema>,
  ): Promise<EvalSuite> {
    const scope = await this.scope(context, slug, 'tools:write');
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.evalSuite.updateMany({
        where: { ...scope, id: suiteId, version },
        data: { ...input, version: { increment: 1 } },
      });
      const suite = await this.requireSuite(scope, suiteId, tx);
      if (count === 0) {
        throw new AppException('VERSION_CONFLICT', {
          details: { current: toSuiteView(suite) },
        });
      }
      await this.record(tx, context, 'eval_suite.updated', suiteId, {
        name: suite.name,
        tasks: input.tasks.length,
      });
      return toSuiteView(suite);
    });
  }

  /** Takes its runs along; one in progress stops at the next task. */
  async deleteSuite(
    context: WorkspaceContext,
    slug: string,
    suiteId: string,
  ): Promise<void> {
    const scope = await this.scope(context, slug, 'tools:write');
    await this.prisma.$transaction(async (tx) => {
      const suite = await this.requireSuite(scope, suiteId, tx);
      await tx.evalSuite.deleteMany({ where: { ...scope, id: suiteId } });
      await this.record(tx, context, 'eval_suite.deleted', suiteId, {
        name: suite.name,
      });
    });
  }

  /* ------------------------------------------------------------------ runs */

  async listRuns(
    context: WorkspaceContext,
    slug: string,
    suiteId: string,
  ): Promise<EvalRun[]> {
    const scope = await this.scope(context, slug);
    await this.requireSuite(scope, suiteId);
    const rows = await this.prisma.evalRun.findMany({
      where: { ...scope, suiteId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: RUNS_SHOWN,
      include: runInclude,
      omit: runOmit,
    });
    return this.views(scope.workspaceId, rows);
  }

  async getRun(
    context: WorkspaceContext,
    slug: string,
    runId: string,
  ): Promise<EvalRunDetail> {
    const scope = await this.scope(context, slug);
    const row = await this.prisma.evalRun.findFirst({
      where: { ...scope, id: runId },
      include: { ...runInclude, results: true, suite: { select: { name: true } } },
    });
    if (!row) throw new AppException('NOT_FOUND', { message: 'Evaluation not found' });
    const [view] = await this.views(scope.workspaceId, [row]);
    return {
      ...view!,
      suiteName: row.suite.name,
      tasks: evalTasksSchema.parse(row.tasks),
      results: row.results.map((result) => evalTaskResultSchema.parse(result)),
    };
  }

  async estimate(
    context: WorkspaceContext,
    slug: string,
    suiteId: string,
    query: z.output<typeof evalEstimateQuerySchema>,
  ): Promise<EvalEstimate> {
    const scope = await this.scope(context, slug);
    const suite = await this.requireSuite(scope, suiteId);
    const { settings } = this.ai;
    if (!settings) throw new AppException('AI_NOT_CONFIGURED');
    const setup = await this.tools.load(
      scope.workspaceId,
      scope.projectId,
      query.toolsetId ?? null,
    );
    return this.estimateOf(this.prisma, scope.workspaceId, {
      settings,
      quality: query.quality ?? false,
      setup,
      tasks: (suite.tasks as unknown[]).length,
    });
  }

  async startRun(
    context: WorkspaceContext,
    slug: string,
    suiteId: string,
    input: z.output<typeof startEvalRunSchema>,
  ): Promise<EvalStarted> {
    const scope = await this.scope(context, slug, 'tools:write');
    await this.requireSuite(scope, suiteId);
    const { settings } = this.ai;
    if (!settings) throw new AppException('AI_NOT_CONFIGURED');
    const setup = await this.tools.load(
      scope.workspaceId,
      scope.projectId,
      input.toolsetId ?? null,
    );
    return this.prisma.$transaction(async (tx) => {
      await this.assertMayStart(tx, scope);
      if (input.live) await this.assertLiveAllowed(tx, scope.workspaceId);
      const suite = await this.requireSuite(scope, suiteId, tx);
      const taskCount = (suite.tasks as unknown[]).length;
      const toolCount = setup.tools.length;
      if (taskCount === 0 || toolCount === 0 || toolCount > MAX_EVAL_TOOLS) {
        throw new AppException('EVAL_NOT_RUNNABLE');
      }
      const estimate = await this.estimateOf(tx, scope.workspaceId, {
        settings,
        quality: input.quality,
        setup,
        tasks: taskCount,
      });
      if (!estimate.withinBudget) {
        throw new AppException('AI_BUDGET_EXHAUSTED', {
          message:
            'This evaluation needs more than what is left of this month’s budget',
        });
      }
      const runId = randomUUID();
      const operation = await this.outbox.enqueue(
        tx,
        evalRunJob,
        { runId },
        {
          ...scope,
          createdById: context.principal.userId,
          summary: `Evaluation “${suite.name}”`,
        },
      );
      await tx.evalRun.create({
        data: {
          ...scope,
          id: runId,
          suiteId,
          operationId: operation.id,
          createdById: context.principal.userId,
          model: estimate.model,
          live: input.live,
          toolsetId: setup.toolset?.id ?? null,
          toolsetName: setup.toolset?.name ?? null,
          tasks: suite.tasks as Prisma.InputJsonValue,
          taskCount,
        },
      });
      await this.record(tx, context, 'eval_run.started', suiteId, {
        name: suite.name,
        runId,
        model: estimate.model,
        live: input.live,
      });
      return { operationId: operation.id, runId };
    });
  }

  async writeStarterTasks(
    context: WorkspaceContext,
    slug: string,
  ): Promise<EvalStarted> {
    const scope = await this.scope(context, slug, 'tools:write');
    if (!this.ai.settings) throw new AppException('AI_NOT_CONFIGURED');
    return this.prisma.$transaction(async (tx) => {
      await this.assertMayStart(tx, scope);
      const [tools, suites] = await Promise.all([
        tx.tool.count({ where: { ...scope, enabled: true, removedFromSpecAt: null } }),
        tx.evalSuite.count({ where: scope }),
      ]);
      if (tools === 0) {
        throw new AppException('EVAL_NOT_RUNNABLE', {
          message: 'This project has no enabled tools to write tasks for',
          hint: 'Import an API or enable a tool first.',
        });
      }
      if (suites >= MAX_EVAL_SUITES) throw new AppException('EVAL_SUITE_LIMIT');
      const operation = await this.outbox.enqueue(
        tx,
        evalTasksJob,
        {},
        {
          ...scope,
          createdById: context.principal.userId,
          summary: 'Write evaluation tasks',
        },
      );
      return { operationId: operation.id, runId: null };
    });
  }

  /* --------------------------------------------------------------- helpers */

  private async scope(
    context: WorkspaceContext,
    slug: string,
    permission: 'workspace:read' | 'tools:write' = 'workspace:read',
  ): Promise<{ workspaceId: string; projectId: string }> {
    const { id } = await this.access.requireProject(context, slug, permission);
    return { workspaceId: context.workspaceId, projectId: id };
  }

  private async lock(
    tx: JobTx,
    { workspaceId, projectId }: { workspaceId: string; projectId: string },
  ): Promise<void> {
    if (!(await lockProject(tx, workspaceId, projectId))) throw projectNotFound();
  }

  private async requireSuite(
    scope: { workspaceId: string; projectId: string },
    id: string,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<EvalSuiteRow> {
    const suite = await client.evalSuite.findFirst({ where: { ...scope, id } });
    if (!suite) throw new AppException('NOT_FOUND', { message: 'Suite not found' });
    return suite;
  }

  /** Under the lock, two clicks can't both see "nothing running". */
  private async assertMayStart(
    tx: JobTx,
    scope: { workspaceId: string; projectId: string },
  ): Promise<void> {
    await this.lock(tx, scope);
    if (!(await this.ai.isAllowed(tx, scope.workspaceId))) {
      throw new AppException('AI_NOT_ENABLED');
    }
    if (!(await this.ai.hasBudget(tx, scope.workspaceId))) {
      throw new AppException('AI_BUDGET_EXHAUSTED');
    }
    const active = await tx.operation.findFirst({
      where: { ...scope, type: 'EVAL_RUN', status: { in: ['QUEUED', 'RUNNING'] } },
      select: { id: true },
    });
    if (active) throw new AppException('EVAL_IN_PROGRESS');
  }

  private async assertLiveAllowed(tx: JobTx, workspaceId: string): Promise<void> {
    const workspace = await tx.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { settings: true },
    });
    if (!effectiveSettings(workspace.settings).aiLiveEvals) {
      throw new AppException('EVAL_LIVE_NOT_ALLOWED');
    }
  }

  /** Rough: the tools and instructions go out with every request. */
  private async estimateOf(
    client: Prisma.TransactionClient,
    workspaceId: string,
    input: {
      settings: LlmSettings;
      quality: boolean;
      setup: EvalSetup;
      tasks: number;
    },
  ): Promise<EvalEstimate> {
    const { settings, setup, tasks } = input;
    const model = input.quality ? settings.qualityModel : settings.fastModel;
    const seen = setup.tools.map((t) => [t.name, t.description, t.inputSchema]);
    const prefix = Math.ceil((setup.system.length + JSON.stringify(seen).length) / 4);
    const cached = settings.provider === 'anthropic' && prefix >= MIN_CACHED_TOKENS;
    const usage = {
      promptTokens: prefix + PROMPT_TOKENS_PER_REQUEST,
      completionTokens: COMPLETION_TOKENS_PER_REQUEST,
      cacheReadTokens: cached ? prefix : 0,
    };
    const requests = tasks * REQUESTS_PER_TASK;
    const tokens = requests * (budgetedPromptTokens(usage) + usage.completionTokens);
    const cost = costMicroUsd(model, usage);
    const used = await this.ai.usedTokens(client, workspaceId);
    return {
      model,
      tools: setup.tools.length,
      tasks,
      tokens,
      costMicroUsd: cost === null ? null : cost * requests,
      withinBudget: used + tokens <= this.ai.monthlyBudget,
    };
  }

  private async views(workspaceId: string, rows: RunRow[]): Promise<EvalRun[]> {
    const open = rows.filter((row) => !row.finishedAt).map((row) => row.operationId);
    const operations =
      open.length > 0
        ? await this.prisma.operation.findMany({
            where: { workspaceId, id: { in: open } },
            select: { id: true, status: true, errorMessage: true },
          })
        : [];
    const byId = new Map(operations.map((operation) => [operation.id, operation]));
    return rows.map((row) => toRunView(row, byId.get(row.operationId)));
  }

  private record(
    tx: JobTx,
    context: WorkspaceContext,
    action:
      | 'eval_suite.created'
      | 'eval_suite.updated'
      | 'eval_suite.deleted'
      | 'eval_run.started',
    id: string,
    metadata: Record<string, string | number | boolean>,
  ): Promise<void> {
    return this.audit.record(
      {
        action,
        workspaceId: context.workspaceId,
        target: { type: 'EvalSuite', id },
        metadata,
      },
      tx,
    );
  }
}

/** Old operations are cleaned up before runs are: that run never finished. */
function statusOf(row: RunRow, operation?: OperationState): EvalRunStatus {
  if (row.finishedAt) return 'SUCCEEDED';
  if (!operation || operation.status === 'SUCCEEDED') return 'FAILED';
  return operation.status;
}

function toRunView(row: RunRow, operation?: OperationState): EvalRun {
  const status = statusOf(row, operation);
  return {
    id: row.id,
    suiteId: row.suiteId,
    status,
    error: status === 'FAILED' ? (operation?.errorMessage ?? null) : null,
    model: row.model,
    live: row.live,
    toolsetName: row.toolsetName,
    toolCount: row.toolCount,
    fingerprint: row.fingerprint,
    taskCount: row.taskCount,
    tasksDone: row._count.results,
    metrics: row.metrics ? evalMetricsSchema.parse(row.metrics) : null,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

function toSuiteView(row: EvalSuiteRow): EvalSuite {
  return {
    id: row.id,
    name: row.name,
    tasks: evalTasksSchema.parse(row.tasks),
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
  };
}
