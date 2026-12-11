import { Injectable } from '@nestjs/common';
import { Prisma } from '@specagentify/database';
import {
  apiKeyCapabilities,
  type CreatePolicyInput,
  type Guardrail,
  MAX_POLICIES_PER_WORKSPACE,
  type Policy,
  type PolicyAppliesTo,
  policyAppliesToSchema,
  type PolicyPreviewInput,
  type PolicyPreviewResult,
  type PolicyShape,
  policyShapeIssues,
  type PolicyTraceRow,
  READ_METHODS,
  storedGuardrailSchema,
  toolsetSlugSchema,
  toValidationErrorDetails,
  type UpdatePolicyInput,
} from '@specagentify/shared';
import { textSecurityFindings } from '@specagentify/tool-engine';
import { AuditService } from '../audit/audit.service';
import type { WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { buildInstructions } from '../mcp/instructions.builder';
import { ToolRegistryCache } from '../mcp/tool-registry.cache';
import { type McpToolset, parseStoredRules, servedTools } from '../mcp/toolset-scope';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { effectiveTool, type ToolRow } from '../tools/effective';
import { policyRecordSelect } from './policy-records';
import { evaluateGuardrails, type ToolFacts } from './policy-resolver';

type Tx = Prisma.TransactionClient;
type Db = PrismaService | Tx;

const policySelect = {
  ...policyRecordSelect,
  version: true,
  updatedAt: true,
  project: { select: { slug: true, name: true } },
  tool: { select: { wireName: true } },
} satisfies Prisma.PolicySelect;

type PolicyRow = Prisma.PolicyGetPayload<{ select: typeof policySelect }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const policyNotFound = () =>
  new AppException('NOT_FOUND', { message: 'Policy not found' });

/** Shown to agents, so screened like tool and toolset text. */
function assertSafeText(name: string, content: string | null | undefined): void {
  const findings = [
    ...textSecurityFindings(name, 'name'),
    ...(content ? textSecurityFindings(content, 'content') : []),
  ];
  if (findings.some((f) => f.severity === 'critical')) {
    throw new AppException('POLICY_CONTENT_UNSAFE', {
      details: { findings: findings.map((f) => ({ code: f.code, path: f.path })) },
    });
  }
}

function assertShape(shape: PolicyShape): void {
  const issues = policyShapeIssues(shape);
  if (issues.length) {
    throw new AppException('VALIDATION_FAILED', {
      details: toValidationErrorDetails(
        issues.map((issue) => ({ path: [issue.path], message: issue.message })),
      ),
    });
  }
}

/**
 * Policies (S13). Every write bumps `Project.policyVersion` (one project, or
 * all of them for a workspace policy) in the same transaction, so MCP
 * registries rebuild; guardrails are read per call and apply at once.
 */
@Injectable()
export class PoliciesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly registry: ToolRegistryCache,
    private readonly audit: AuditService,
  ) {}

  /**
   * Ordered as agents see them. With a project (or tool), what applies to
   * it: workspace policies too. Policies of trashed projects are hidden.
   */
  async list(
    context: WorkspaceContext,
    query: { scope?: Policy['scope']; projectId?: string; toolId?: string },
  ): Promise<Policy[]> {
    let applies: Prisma.PolicyWhereInput | undefined;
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
    const rows = await this.prisma.policy.findMany({
      where: {
        workspaceId: context.workspaceId,
        ...(query.scope ? { scope: query.scope } : {}),
        AND: [
          ...(applies ? [applies] : []),
          { OR: [{ projectId: null }, { project: { deletedAt: null } }] },
        ],
      },
      select: policySelect,
      orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toView);
  }

  async create(context: WorkspaceContext, body: CreatePolicyInput): Promise<Policy> {
    // The pipe applied createPolicySchema (shape included).
    assertSafeText(body.name, body.content);
    const row = await this.prisma.$transaction(async (tx) => {
      const count = await tx.policy.count({
        where: { workspaceId: context.workspaceId },
      });
      if (count >= MAX_POLICIES_PER_WORKSPACE) throw new AppException('POLICY_LIMIT');
      const projectId = body.scope === 'ACCOUNT' ? null : (body.projectId ?? null);
      const toolId = body.scope === 'TOOL' ? (body.toolId ?? null) : null;
      await this.checkTargets(tx, context, projectId, toolId, body.guardrail ?? null);
      const created = await tx.policy.create({
        data: {
          workspaceId: context.workspaceId,
          createdById: context.principal.userId,
          scope: body.scope,
          kind: body.kind,
          projectId,
          toolId,
          name: body.name,
          content: body.content?.trim() || null,
          appliesTo: jsonOrNull(body.kind === 'GUIDANCE' ? body.appliesTo : null),
          guardrail: jsonOrNull(body.kind === 'GUARDRAIL' ? body.guardrail : null),
          priority: body.priority ?? 100,
          enabled: body.enabled ?? true,
        },
        select: policySelect,
      });
      await this.bump(tx, context, created);
      await this.record(tx, context, 'policy.created', created, {});
      return created;
    });
    return toView(row);
  }

  async update(
    context: WorkspaceContext,
    id: string,
    body: UpdatePolicyInput,
  ): Promise<Policy> {
    const row = await this.prisma.$transaction(async (tx) => {
      const current = await this.find(tx, context, id);
      if (current.version !== body.version) {
        throw new AppException('VERSION_CONFLICT', {
          details: { current: toView(current) },
        });
      }
      const stored = storedGuardrailSchema.safeParse(current.guardrail);
      const merged = {
        scope: current.scope,
        kind: current.kind,
        projectId: current.projectId,
        toolId: current.toolId,
        name: body.name ?? current.name,
        content:
          body.content !== undefined ? body.content?.trim() || null : current.content,
        appliesTo:
          body.appliesTo !== undefined
            ? body.appliesTo
            : (parseAppliesTo(current.appliesTo) ?? null),
        guardrail:
          body.guardrail ?? (stored.success ? (stored.data as Guardrail) : null),
      } satisfies PolicyShape;
      assertShape(merged);
      assertSafeText(merged.name, merged.content);
      if (body.guardrail) {
        await this.checkTargets(
          tx,
          context,
          current.projectId,
          current.toolId,
          body.guardrail,
        );
      }
      const fields = (
        ['name', 'content', 'appliesTo', 'guardrail', 'priority', 'enabled'] as const
      ).filter((field) => body[field] !== undefined);
      const { count } = await tx.policy.updateMany({
        where: {
          id: current.id,
          workspaceId: context.workspaceId,
          version: current.version,
        },
        data: {
          name: merged.name,
          content: merged.content,
          ...(body.appliesTo !== undefined
            ? { appliesTo: jsonOrNull(body.appliesTo) }
            : {}),
          ...(body.guardrail !== undefined
            ? { guardrail: jsonOrNull(body.guardrail) }
            : {}),
          ...(body.priority !== undefined ? { priority: body.priority } : {}),
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
          version: { increment: 1 },
        },
      });
      if (count === 0) throw new AppException('VERSION_CONFLICT');
      const updated = await this.find(tx, context, id);
      await this.bump(tx, context, updated);
      await this.record(tx, context, 'policy.updated', updated, { fields });
      return updated;
    });
    return toView(row);
  }

  async remove(context: WorkspaceContext, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const row = await this.find(tx, context, id);
      await tx.policy.deleteMany({
        where: { id: row.id, workspaceId: context.workspaceId },
      });
      await this.bump(tx, context, row);
      await this.record(tx, context, 'policy.deleted', row, {});
    });
  }

  /**
   * What the agent sees (byte-identical to MCP: same registry, same builder)
   * and whether a call of the chosen tool would be allowed (nothing counted).
   */
  async preview(
    context: WorkspaceContext,
    slug: string,
    body: PolicyPreviewInput,
  ): Promise<PolicyPreviewResult> {
    const project = await this.access.requireProject(context, slug);
    const toolset = body.toolsetSlug
      ? await this.findToolset(context, project.id, body.toolsetSlug)
      : undefined;
    const key = body.apiKeyId
      ? await this.findKey(context, project.id, body.apiKeyId, toolset?.id)
      : undefined;
    const capabilities = key?.capabilities ?? [...apiKeyCapabilities];
    const registry = await this.registry.get(
      context.workspaceId,
      project.id,
      project.toolsVersion,
      project.policyVersion,
    );
    const instructions = buildInstructions({
      projectName: project.name,
      projectDescription: project.description,
      capabilities,
      policies: registry.instructionsPolicies.text,
      ...(toolset ? { toolset } : {}),
    });
    const result: PolicyPreviewResult = {
      instructions,
      tool: null,
      decision: null,
      trace: [],
      overflow: { instructions: registry.instructionsPolicies.dropped, tool: [] },
    };
    if (!body.toolId) return result;

    const registered = registry.tools.find((t) => t.id === body.toolId);
    const facts =
      registered ?? (await this.toolFacts(context, project.id, body.toolId));
    const served = !!registered && servedTools(registry, toolset).includes(registered);
    if (registered && served) {
      result.tool = {
        id: registered.id,
        wireName: registered.wire.name,
        description: registered.wire.description,
      };
      result.overflow.tool = registered.policyDropped;
    }
    const trace: PolicyTraceRow[] = [];
    trace.push({
      policyId: null,
      name: 'Tool availability',
      type: 'availability',
      applies: !served,
      effect: served ? 'none' : 'block',
      reason: served
        ? 'Agents on this endpoint can see the tool'
        : registered
          ? 'The tool isn’t in this toolset'
          : 'The tool is disabled or no longer in the spec',
    });
    const needed = facts.readOnly ? 'mcp:tools:call:read' : 'mcp:tools:call:write';
    const able = capabilities.includes(needed);
    trace.push({
      policyId: null,
      name: 'API key abilities',
      type: 'capability',
      applies: !able,
      effect: able ? 'none' : 'block',
      reason: able
        ? key
          ? 'The key may call this kind of tool'
          : 'No key chosen: every ability assumed'
        : facts.readOnly
          ? 'The key can’t call read-only tools'
          : 'The key can’t call tools that change data',
    });
    const guardrails = await this.prisma.policy.findMany({
      where: {
        workspaceId: context.workspaceId,
        kind: 'GUARDRAIL',
        enabled: true,
        OR: [
          { scope: 'ACCOUNT' },
          { scope: 'PROJECT', projectId: project.id },
          { scope: 'TOOL', projectId: project.id, toolId: facts.id },
        ],
      },
      select: policyRecordSelect,
    });
    const evaluation = evaluateGuardrails(guardrails, {
      projectId: project.id,
      tool: facts,
      apiKeyId: key?.id,
      toolsetId: toolset?.id,
    });
    trace.push(...evaluation.trace);
    result.trace = trace;
    result.decision = trace.some((row) => row.effect === 'block')
      ? 'blocked'
      : 'allowed';
    return result;
  }

  // --- helpers ---------------------------------------------------------------

  private async find(
    db: Db,
    context: WorkspaceContext,
    id: string,
  ): Promise<PolicyRow> {
    if (!UUID.test(id)) throw policyNotFound();
    const row = await db.policy.findFirst({
      where: { id, workspaceId: context.workspaceId },
      select: policySelect,
    });
    if (!row) throw policyNotFound();
    return row;
  }

  /** Targets and guardrail ids must be this workspace's (and project's). */
  private async checkTargets(
    tx: Tx,
    context: WorkspaceContext,
    projectId: string | null,
    toolId: string | null,
    guardrail: Guardrail | null,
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
      const tool = await tx.tool.count({
        where: { id: toolId, projectId: projectId!, workspaceId },
      });
      if (!tool) throw new AppException('NOT_FOUND', { message: 'Tool not found' });
    }
    if (guardrail?.apiKeyIds) {
      const keys = await tx.apiKey.count({
        where: { workspaceId, id: { in: guardrail.apiKeyIds } },
      });
      if (keys !== guardrail.apiKeyIds.length)
        throw new AppException('NOT_FOUND', { message: 'API key not found' });
    }
    if (guardrail?.toolsetIds) {
      const toolsets = await tx.toolset.count({
        where: {
          workspaceId,
          id: { in: guardrail.toolsetIds },
          ...(projectId ? { projectId } : {}),
        },
      });
      if (toolsets !== guardrail.toolsetIds.length)
        throw new AppException('NOT_FOUND', { message: 'Toolset not found' });
    }
  }

  /** Workspace policy → every project's agents; otherwise its project's. */
  private async bump(
    tx: Tx,
    context: WorkspaceContext,
    row: Pick<PolicyRow, 'scope' | 'projectId'>,
  ): Promise<void> {
    await tx.project.updateMany({
      where:
        row.scope === 'ACCOUNT' || !row.projectId
          ? { workspaceId: context.workspaceId }
          : { workspaceId: context.workspaceId, id: row.projectId },
      data: { policyVersion: { increment: 1 } },
    });
  }

  private async findToolset(
    context: WorkspaceContext,
    projectId: string,
    slug: string,
  ): Promise<McpToolset> {
    const missing = () =>
      new AppException('NOT_FOUND', { message: 'Toolset not found' });
    if (!toolsetSlugSchema.safeParse(slug).success) throw missing();
    const row = await this.prisma.toolset.findFirst({
      where: { workspaceId: context.workspaceId, projectId, slug },
      select: {
        id: true,
        slug: true,
        name: true,
        instructions: true,
        version: true,
        rules: true,
        tools: { select: { toolId: true } },
      },
    });
    if (!row) throw missing();
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      instructions: row.instructions,
      version: row.version,
      rules: parseStoredRules(row.rules).rules,
      pickIds: row.tools.map((t) => t.toolId),
    };
  }

  /** As `McpGuard` would see it: in scope for this project (and toolset). */
  private async findKey(
    context: WorkspaceContext,
    projectId: string,
    apiKeyId: string,
    toolsetId: string | undefined,
  ): Promise<{ id: string; capabilities: string[] }> {
    const key = await this.prisma.apiKey.findFirst({
      where: { id: apiKeyId, workspaceId: context.workspaceId, revokedAt: null },
      select: {
        id: true,
        capabilities: true,
        projects: {
          where: { projectId },
          select: { toolsetScoped: true, toolsets: { select: { toolsetId: true } } },
        },
      },
    });
    const scope = key?.projects[0];
    const reachable =
      !!scope &&
      (!scope.toolsetScoped ||
        (!!toolsetId && scope.toolsets.some((t) => t.toolsetId === toolsetId)));
    if (!key || !reachable) {
      throw new AppException('NOT_FOUND', {
        message: 'This key can’t reach that endpoint',
      });
    }
    return { id: key.id, capabilities: key.capabilities };
  }

  /** A tool the registry doesn't serve (disabled, removed): still simulated. */
  private async toolFacts(
    context: WorkspaceContext,
    projectId: string,
    toolId: string,
  ): Promise<ToolFacts> {
    const row = await this.prisma.tool.findFirst({
      where: { id: toolId, projectId, workspaceId: context.workspaceId },
      select: {
        id: true,
        canonicalName: true,
        wireName: true,
        method: true,
        enabled: true,
        base: true,
        enrichment: true,
        overrides: true,
        qualityScore: true,
      },
    });
    if (!row) throw new AppException('NOT_FOUND', { message: 'Tool not found' });
    const effective = effectiveTool(row as unknown as ToolRow);
    return {
      id: row.id,
      canonicalName: row.canonicalName,
      tags: [...(effective.tags ?? [])],
      readOnly: READ_METHODS.includes(row.method.toUpperCase()),
    };
  }

  private async record(
    tx: Tx,
    context: WorkspaceContext,
    action: 'policy.created' | 'policy.updated' | 'policy.deleted',
    row: PolicyRow,
    extra: Record<string, unknown>,
  ): Promise<void> {
    // A full snapshot, so version history can be rebuilt from audit later.
    const { project: _project, tool: _tool, ...snapshot } = row;
    await this.audit.record(
      {
        action,
        workspaceId: context.workspaceId,
        target: { type: 'policy', id: row.id },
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

function parseAppliesTo(raw: unknown): PolicyAppliesTo | null | undefined {
  if (raw === null || raw === undefined) return null;
  const parsed = policyAppliesToSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** SQL NULL for a nullable JSON column (the CHECKs test `IS NULL`). */
function jsonOrNull(value: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return value === null || value === undefined
    ? Prisma.DbNull
    : (value as Prisma.InputJsonValue);
}

function toView(row: PolicyRow): Policy {
  const guardrail = storedGuardrailSchema.safeParse(row.guardrail);
  return {
    id: row.id,
    scope: row.scope,
    kind: row.kind,
    projectId: row.projectId,
    projectSlug: row.project?.slug ?? null,
    projectName: row.project?.name ?? null,
    toolId: row.toolId,
    toolName: row.tool?.wireName ?? null,
    name: row.name,
    content: row.content,
    appliesTo: parseAppliesTo(row.appliesTo) ?? null,
    guardrail:
      row.guardrail === null ? null : guardrail.success ? guardrail.data : null,
    priority: row.priority,
    enabled: row.enabled,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
