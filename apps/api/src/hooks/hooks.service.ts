import { Injectable } from '@nestjs/common';
import { Prisma } from '@specagentify/database';
import {
  createHookSchema,
  errorHookSampleSchema,
  type Hook,
  type HookDryRunResult,
  type HookPhase,
  hookShapeIssues,
  type HookStep,
  hookStepsSchema,
  MAX_HOOKS_PER_PHASE,
  MAX_HOOKS_PER_WORKSPACE,
  policyAppliesToSchema,
  preHookSampleSchema,
  storedHookStepsSchema,
  toValidationErrorDetails,
  type UpdateHookInput,
} from '@specagentify/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { redactSensitive, SENSITIVE_KEY, SENSITIVE_VALUE } from '../common/redaction';
import { PrismaService } from '../prisma/prisma.service';
import { effectiveTool, inputArgNames, type ToolRow } from '../tools/effective';
import {
  HookClock,
  HookFailure,
  mapErrorMessage,
  type ReadyHook,
  retryPolicy,
  runArgHooks,
  runRequestHooks,
  runResponseHooks,
  type TraceRow,
} from './engine/engine';

type Tx = Prisma.TransactionClient;
type Db = PrismaService | Tx;

const hookSelect = {
  id: true,
  scope: true,
  phase: true,
  projectId: true,
  toolId: true,
  name: true,
  steps: true,
  appliesTo: true,
  priority: true,
  enabled: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  project: { select: { slug: true, name: true } },
  tool: { select: { wireName: true } },
} satisfies Prisma.HookSelect;

type HookRow = Prisma.HookGetPayload<{ select: typeof hookSelect }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hookNotFound = () => new AppException('NOT_FOUND', { message: 'Hook not found' });

const invalid = (fieldErrors: Record<string, string[]>) =>
  new AppException('VALIDATION_FAILED', { details: { fieldErrors, formErrors: [] } });

function assertShape(shape: Parameters<typeof hookShapeIssues>[0]): void {
  const issues = hookShapeIssues(shape);
  if (issues.length) {
    throw new AppException('VALIDATION_FAILED', {
      details: toValidationErrorDetails(
        issues.map((issue) => ({
          path: issue.path.split('.'),
          message: issue.message,
        })),
      ),
    });
  }
}

const looksSecret = (text: string) =>
  SENSITIVE_VALUE.some((pattern) => pattern.test(text));

/**
 * Hook values are stored in plain text, shown in the UI and copied into
 * audit snapshots: nothing secret-looking may go in (use a credential).
 */
function assertNoSecrets(steps: readonly HookStep[]): void {
  const errors: Record<string, string[]> = {};
  const flag = (index: number, message: string) =>
    (errors[`steps.${index}`] ??= []).push(message);
  steps.forEach((step, index) => {
    if (step.type === 'set_header' || step.type === 'set_query') {
      if (SENSITIVE_KEY.test(step.name)) {
        flag(
          index,
          `“${step.name}” looks like it carries a secret: use a credential instead`,
        );
      }
      if (looksSecret(step.value))
        flag(index, 'This value looks like a secret: use a credential instead');
    }
    if (step.type === 'set_arg_default') {
      if (SENSITIVE_KEY.test(step.arg)) {
        flag(
          index,
          `“${step.arg}” looks like it carries a secret: use a credential instead`,
        );
      }
      if (looksSecret(JSON.stringify(step.value))) {
        flag(index, 'This value looks like a secret: use a credential instead');
      }
    }
  });
  if (Object.keys(errors).length) throw invalid(errors);
}

/**
 * Hooks (S14). Every write bumps `Project.policyVersion` (the agent-config
 * version: one project, or all of them for a workspace hook) in the same
 * transaction, so MCP registries rebuild (response hooks change the
 * published output schema). Calls read hooks fresh.
 */
@Injectable()
export class HooksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(
    context: WorkspaceContext,
    query: {
      scope?: Hook['scope'];
      phase?: HookPhase;
      projectId?: string;
      toolId?: string;
    },
  ): Promise<Hook[]> {
    let applies: Prisma.HookWhereInput | undefined;
    if (query.toolId) {
      const tool = await this.prisma.tool.findFirst({
        where: { id: query.toolId, workspaceId: context.workspaceId },
        select: { projectId: true },
      });
      if (!tool) throw new AppException('NOT_FOUND', { message: 'Tool not found' });
      applies = {
        OR: [
          { scope: 'ACCOUNT' },
          { scope: 'PROJECT', projectId: tool.projectId },
          { scope: 'TOOL', toolId: query.toolId },
        ],
      };
    } else if (query.projectId) {
      applies = { OR: [{ scope: 'ACCOUNT' }, { projectId: query.projectId }] };
    }
    const rows = await this.prisma.hook.findMany({
      where: {
        workspaceId: context.workspaceId,
        ...(query.scope ? { scope: query.scope } : {}),
        ...(query.phase ? { phase: query.phase } : {}),
        AND: [
          ...(applies ? [applies] : []),
          { OR: [{ projectId: null }, { project: { deletedAt: null } }] },
        ],
      },
      select: hookSelect,
      // Postgres sorts enums in declaration order: ACCOUNT, PROJECT, TOOL.
      orderBy: [
        { scope: 'asc' },
        { priority: 'desc' },
        { createdAt: 'asc' },
        { id: 'asc' },
      ],
    });
    return rows.map(toView);
  }

  async create(
    context: WorkspaceContext,
    body: z.output<typeof createHookSchema>,
  ): Promise<Hook> {
    const steps = body.steps;
    assertNoSecrets(steps);
    const row = await this.prisma.$transaction(async (tx) => {
      const count = await tx.hook.count({
        where: { workspaceId: context.workspaceId },
      });
      if (count >= MAX_HOOKS_PER_WORKSPACE) {
        throw new AppException('HOOK_LIMIT', {
          message: `A workspace has at most ${MAX_HOOKS_PER_WORKSPACE} hooks`,
        });
      }
      const projectId = body.scope === 'ACCOUNT' ? null : (body.projectId ?? null);
      const toolId = body.scope === 'TOOL' ? (body.toolId ?? null) : null;
      await this.checkTargets(tx, context, projectId, toolId, steps);
      if (body.enabled ?? true) {
        await this.checkPhaseCap(tx, context, body.phase, projectId, toolId);
      }
      const created = await tx.hook.create({
        data: {
          workspaceId: context.workspaceId,
          createdById: context.principal.userId,
          scope: body.scope,
          phase: body.phase,
          projectId,
          toolId,
          name: body.name,
          steps: steps as unknown as Prisma.InputJsonValue,
          appliesTo:
            body.scope !== 'TOOL' && body.appliesTo
              ? (body.appliesTo as Prisma.InputJsonValue)
              : Prisma.DbNull,
          priority: body.priority ?? 100,
          enabled: body.enabled ?? true,
        },
        select: hookSelect,
      });
      await this.bump(tx, context, created);
      await this.record(tx, context, 'hook.created', created, {});
      return created;
    });
    return toView(row);
  }

  async update(
    context: WorkspaceContext,
    id: string,
    body: UpdateHookInput,
  ): Promise<Hook> {
    const row = await this.prisma.$transaction(async (tx) => {
      const current = await this.find(tx, context, id);
      if (current.version !== body.version) {
        throw new AppException('VERSION_CONFLICT', {
          details: { current: toView(current) },
        });
      }
      const steps = body.steps ?? current.steps;
      const appliesTo =
        body.appliesTo !== undefined ? body.appliesTo : (current.appliesTo ?? null);
      assertShape({
        scope: current.scope,
        phase: current.phase,
        projectId: current.projectId,
        toolId: current.toolId,
        steps,
        appliesTo,
      });
      const parsed = hookStepsSchema(current.phase).parse(steps);
      assertNoSecrets(parsed);
      if (body.steps) {
        await this.checkTargets(tx, context, current.projectId, current.toolId, parsed);
      }
      const enabled = body.enabled ?? current.enabled;
      if (enabled && (!current.enabled || body.appliesTo !== undefined)) {
        await this.checkPhaseCap(
          tx,
          context,
          current.phase,
          current.projectId,
          current.toolId,
          current.id,
        );
      }
      const fields = (
        ['name', 'steps', 'appliesTo', 'priority', 'enabled'] as const
      ).filter((field) => body[field] !== undefined);
      const { count } = await tx.hook.updateMany({
        where: {
          id: current.id,
          workspaceId: context.workspaceId,
          version: current.version,
        },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.steps !== undefined
            ? { steps: parsed as unknown as Prisma.InputJsonValue }
            : {}),
          ...(body.appliesTo !== undefined
            ? {
                appliesTo: body.appliesTo
                  ? (body.appliesTo as Prisma.InputJsonValue)
                  : Prisma.DbNull,
              }
            : {}),
          ...(body.priority !== undefined ? { priority: body.priority } : {}),
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
          version: { increment: 1 },
        },
      });
      if (count === 0) throw new AppException('VERSION_CONFLICT');
      const updated = await this.find(tx, context, id);
      await this.bump(tx, context, updated);
      await this.record(tx, context, 'hook.updated', updated, { fields });
      return updated;
    });
    return toView(row);
  }

  async remove(context: WorkspaceContext, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const row = await this.find(tx, context, id);
      await tx.hook.deleteMany({
        where: { id: row.id, workspaceId: context.workspaceId },
      });
      await this.bump(tx, context, row);
      await this.record(tx, context, 'hook.deleted', row, {});
    });
  }

  /** Steps applied to a sample; nothing is saved or sent. */
  dryRun(phase: HookPhase, rawSteps: unknown, sample: unknown): HookDryRunResult {
    const steps = hookStepsSchema(phase).safeParse(rawSteps);
    if (!steps.success) {
      throw new AppException('VALIDATION_FAILED', {
        details: toValidationErrorDetails(
          steps.error.issues.map((i) => ({ ...i, path: ['steps', ...i.path] })),
        ),
      });
    }
    const hooks: ReadyHook[] = [{ name: 'dry-run', steps: steps.data }];
    const trace: TraceRow[] = [];
    const clock = new HookClock();
    const rows = () => trace.map(({ hook: _hook, ...row }) => row);
    try {
      if (phase === 'PRE') {
        const input = parseSample(preHookSampleSchema, sample);
        const { args } = runArgHooks(hooks, input.args, clock, trace);
        const base = new URL('https://upstream.invalid/');
        for (const [name, value] of Object.entries(input.query ?? {})) {
          base.searchParams.append(name, value);
        }
        const request = runRequestHooks(
          hooks,
          { url: base.toString(), headers: input.headers ?? {} },
          clock,
          trace,
        );
        return {
          result: {
            args,
            headers: request.headers,
            query: Object.fromEntries(new URL(request.url).searchParams),
          },
          trace: rows(),
        };
      }
      if (phase === 'POST') {
        return { result: runResponseHooks(hooks, sample, clock, trace), trace: rows() };
      }
      const input = parseSample(errorHookSampleSchema, sample);
      const code = input.timeout
        ? 'UPSTREAM_TIMEOUT'
        : input.unreachable
          ? 'UPSTREAM_UNREACHABLE'
          : 'UPSTREAM_HTTP_ERROR';
      const retry = retryPolicy(hooks, true, trace);
      const mapped = mapErrorMessage(
        hooks,
        {
          code,
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.body !== undefined ? { body: redactSensitive(input.body) } : {}),
        },
        clock,
        trace,
      );
      return {
        result: { code, message: mapped?.message ?? null, retry: retry ?? null },
        trace: rows(),
      };
    } catch (error) {
      if (!(error instanceof HookFailure)) throw error;
      return {
        result: null,
        trace: rows(),
        error: {
          code: error.code,
          message:
            error.code === 'HOOK_TIMEOUT' ? 'The steps took too long' : error.reason,
        },
      };
    }
  }

  // --- helpers ---------------------------------------------------------------

  private async find(db: Db, context: WorkspaceContext, id: string): Promise<HookRow> {
    if (!UUID.test(id)) throw hookNotFound();
    const row = await db.hook.findFirst({
      where: { id, workspaceId: context.workspaceId },
      select: hookSelect,
    });
    if (!row) throw hookNotFound();
    return row;
  }

  /**
   * Targets are this workspace's; header/query names don't collide with a
   * credential in scope; tool hooks name real arguments and only retry
   * idempotent tools.
   */
  private async checkTargets(
    tx: Tx,
    context: WorkspaceContext,
    projectId: string | null,
    toolId: string | null,
    steps: readonly HookStep[],
  ): Promise<void> {
    const workspaceId = context.workspaceId;
    if (projectId) {
      const project = await tx.project.count({
        where: { id: projectId, workspaceId, deletedAt: null },
      });
      if (!project)
        throw new AppException('NOT_FOUND', { message: 'Project not found' });
    }
    if (toolId) {
      const tool = await tx.tool.findFirst({
        where: { id: toolId, projectId: projectId!, workspaceId },
        select: {
          base: true,
          enrichment: true,
          overrides: true,
          canonicalName: true,
          wireName: true,
          enabled: true,
        },
      });
      if (!tool) throw new AppException('NOT_FOUND', { message: 'Tool not found' });
      const effective = effectiveTool(tool as unknown as ToolRow);
      const known = inputArgNames(effective);
      const errors: Record<string, string[]> = {};
      steps.forEach((step, index) => {
        const names =
          step.type === 'rename_arg'
            ? [step.from, step.to]
            : step.type === 'set_arg_default' || step.type === 'remove_arg'
              ? [step.arg]
              : [];
        for (const name of names) {
          if (!known.has(name)) {
            (errors[`steps.${index}`] ??= []).push(
              `“${name}” isn’t an argument of this tool`,
            );
          }
        }
        if (step.type === 'retry' && effective.safety.idempotent !== true) {
          (errors[`steps.${index}`] ??= []).push(
            'This tool isn’t idempotent, so retrying could repeat a change',
          );
        }
      });
      if (Object.keys(errors).length) throw invalid(errors);
    }
    await this.checkCredentialNames(tx, workspaceId, projectId, steps);
  }

  /** The story's rule: a hook can't set a credential's own header or query name. */
  private async checkCredentialNames(
    tx: Tx,
    workspaceId: string,
    projectId: string | null,
    steps: readonly HookStep[],
  ): Promise<void> {
    const named = steps.flatMap((step, index) =>
      step.type === 'set_header' || step.type === 'set_query'
        ? [
            {
              index,
              kind: step.type === 'set_header' ? 'header' : 'query',
              name: step.name.toLowerCase(),
            },
          ]
        : [],
    );
    if (named.length === 0) return;
    const profiles = await tx.upstreamAuthProfile.findMany({
      where: { workspaceId, ...(projectId ? { projectId } : {}) },
      select: { type: true, config: true },
    });
    const taken = {
      header: new Set<string>(['authorization']),
      query: new Set<string>(),
    };
    for (const profile of profiles) {
      const config = (profile.config ?? {}) as {
        headerName?: unknown;
        in?: unknown;
        name?: unknown;
      };
      if (typeof config.headerName === 'string')
        taken.header.add(config.headerName.toLowerCase());
      if (profile.type === 'API_KEY' && typeof config.name === 'string') {
        (config.in === 'query' ? taken.query : taken.header).add(
          config.name.toLowerCase(),
        );
      }
    }
    const errors: Record<string, string[]> = {};
    for (const { index, kind, name } of named) {
      if (taken[kind as 'header' | 'query'].has(name)) {
        (errors[`steps.${index}`] ??= []).push(
          `A credential in this project sends “${name}”; hooks can’t set it`,
        );
      }
    }
    if (Object.keys(errors).length) throw invalid(errors);
  }

  /**
   * At most `MAX_HOOKS_PER_PHASE` enabled hooks of a phase may apply to any
   * tool. Tag filters are ignored (conservative): workspace hooks + the
   * project's + its busiest tool's.
   */
  private async checkPhaseCap(
    tx: Tx,
    context: WorkspaceContext,
    phase: HookPhase,
    projectId: string | null,
    toolId: string | null,
    excludeId?: string,
  ): Promise<void> {
    const base = {
      workspaceId: context.workspaceId,
      phase,
      enabled: true,
      ...(excludeId ? { id: { not: excludeId } } : {}),
    };
    const account = await tx.hook.count({ where: { ...base, scope: 'ACCOUNT' } });
    const projectCounts = await tx.hook.groupBy({
      by: ['projectId'],
      where: { ...base, scope: 'PROJECT', ...(projectId ? { projectId } : {}) },
      _count: { _all: true },
    });
    const toolCounts = await tx.hook.groupBy({
      by: ['projectId', 'toolId'],
      where: { ...base, scope: 'TOOL', ...(projectId ? { projectId } : {}) },
      _count: { _all: true },
    });
    const perProject = new Map<string, number>();
    for (const g of projectCounts) perProject.set(g.projectId!, g._count._all);
    const busiestTool = new Map<string, number>();
    for (const g of toolCounts) {
      if (toolId && g.toolId !== toolId) continue;
      busiestTool.set(
        g.projectId!,
        Math.max(busiestTool.get(g.projectId!) ?? 0, g._count._all),
      );
    }
    const projects = projectId
      ? [projectId]
      : [...new Set([...perProject.keys(), ...busiestTool.keys()])];
    const worst = Math.max(
      0,
      ...projects.map((p) => (perProject.get(p) ?? 0) + (busiestTool.get(p) ?? 0)),
    );
    if (account + worst + 1 > MAX_HOOKS_PER_PHASE) {
      throw new AppException('HOOK_LIMIT', {
        message: `At most ${MAX_HOOKS_PER_PHASE} enabled “${phase.toLowerCase()}” hooks can apply to one tool`,
      });
    }
  }

  private async bump(
    tx: Tx,
    context: WorkspaceContext,
    row: Pick<HookRow, 'scope' | 'projectId'>,
  ): Promise<void> {
    await tx.project.updateMany({
      where:
        row.scope === 'ACCOUNT' || !row.projectId
          ? { workspaceId: context.workspaceId }
          : { workspaceId: context.workspaceId, id: row.projectId },
      data: { policyVersion: { increment: 1 } },
    });
  }

  private async record(
    tx: Tx,
    context: WorkspaceContext,
    action: 'hook.created' | 'hook.updated' | 'hook.deleted',
    row: HookRow,
    extra: Record<string, unknown>,
  ): Promise<void> {
    const { project: _project, tool: _tool, ...snapshot } = row;
    await this.audit.record(
      {
        action,
        workspaceId: context.workspaceId,
        target: { type: 'hook', id: row.id },
        metadata: {
          ...extra,
          snapshot: {
            ...snapshot,
            createdAt: row.createdAt.toISOString(),
            updatedAt: row.updatedAt.toISOString(),
          },
        },
      },
      tx,
    );
  }
}

function parseSample<T extends z.ZodType>(schema: T, sample: unknown): z.output<T> {
  const parsed = schema.safeParse(sample);
  if (!parsed.success) {
    throw new AppException('VALIDATION_FAILED', {
      details: toValidationErrorDetails(
        parsed.error.issues.map((i) => ({ ...i, path: ['sample', ...i.path] })),
      ),
    });
  }
  return parsed.data;
}

function toView(row: HookRow): Hook {
  const steps = storedHookStepsSchema(row.phase).safeParse(row.steps);
  const appliesTo = policyAppliesToSchema.safeParse(row.appliesTo);
  return {
    id: row.id,
    scope: row.scope,
    phase: row.phase,
    projectId: row.projectId,
    projectSlug: row.project?.slug ?? null,
    projectName: row.project?.name ?? null,
    toolId: row.toolId,
    toolName: row.tool?.wireName ?? null,
    name: row.name,
    steps: steps.success
      ? (steps.data as unknown as Array<Record<string, unknown>>)
      : null,
    appliesTo:
      row.appliesTo === null ? null : appliesTo.success ? appliesTo.data : null,
    priority: row.priority,
    enabled: row.enabled,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
