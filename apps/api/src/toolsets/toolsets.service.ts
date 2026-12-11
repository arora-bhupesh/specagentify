import { Injectable } from '@nestjs/common';
import type { Prisma } from '@specagentify/database';
import {
  type CreateToolsetInput,
  MAX_TOOLSETS_PER_PROJECT,
  resolveMembers,
  type Toolset,
  type ToolsetPreviewInput,
  type ToolsetPreviewResult,
  type ToolsetRule,
  toolsetSlugSchema,
  type UpdateToolsetInput,
} from '@specagentify/shared';
import { textSecurityFindings } from '@specagentify/tool-engine';
import { AuditService } from '../audit/audit.service';
import type { WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { isUniqueViolation } from '../common/prisma-errors';
import type { RegisteredTool, ToolRegistry } from '../mcp/tool-registry.cache';
import { ToolRegistryCache } from '../mcp/tool-registry.cache';
import { parseStoredRules } from '../mcp/toolset-scope';
import { guardrailsTargetingToolset } from '../policies/policy-records';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';

type Tx = Prisma.TransactionClient;
type ProjectRef = {
  id: string;
  slug: string;
  workspaceId: string;
  toolsVersion: number;
  policyVersion: number;
};

const toolsetSelect = {
  id: true,
  projectId: true,
  name: true,
  slug: true,
  description: true,
  instructions: true,
  rules: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  tools: { select: { toolId: true }, orderBy: { toolId: 'asc' } },
} as const;
type ToolsetRow = Prisma.ToolsetGetPayload<{ select: typeof toolsetSelect }>;

const MAX_PREVIEW_TAGS = 200;
const PREVIEW_DESCRIPTION = 200;

const toolsetNotFound = () =>
  new AppException('NOT_FOUND', { message: 'Toolset not found' });

/**
 * Toolsets (S20): curated subsets of a project's tools, each with its own MCP
 * endpoint. Membership is computed from the project's cached tool registry,
 * the same way `tools/list` computes it, so counts and previews match what
 * agents see.
 */
@Injectable()
export class ToolsetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly registry: ToolRegistryCache,
    private readonly audit: AuditService,
  ) {}

  async list(context: WorkspaceContext, slug: string): Promise<Toolset[]> {
    const project = await this.access.requireProject(context, slug);
    const rows = await this.prisma.toolset.findMany({
      where: { workspaceId: context.workspaceId, projectId: project.id },
      select: toolsetSelect,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    const registry = await this.registryOf(project);
    return rows.map((row) => this.view(project, row, registry));
  }

  async get(
    context: WorkspaceContext,
    slug: string,
    toolsetSlug: string,
  ): Promise<Toolset> {
    const project = await this.access.requireProject(context, slug);
    const row = await this.find(this.prisma, context, project.id, toolsetSlug);
    return this.view(project, row, await this.registryOf(project));
  }

  async create(
    context: WorkspaceContext,
    slug: string,
    body: CreateToolsetInput,
  ): Promise<Toolset> {
    const project = await this.access.requireProject(context, slug, 'tools:write');
    assertSafeText(body.name, body.instructions ?? null);
    const toolIds = body.toolIds ?? [];
    const row = await this.prisma
      .$transaction(async (tx) => {
        const count = await tx.toolset.count({
          where: { workspaceId: context.workspaceId, projectId: project.id },
        });
        if (count >= MAX_TOOLSETS_PER_PROJECT) throw new AppException('TOOLSET_LIMIT');
        await this.checkTools(tx, context, project.id, toolIds);
        const created = await tx.toolset.create({
          data: {
            workspaceId: context.workspaceId,
            projectId: project.id,
            createdById: context.principal.userId,
            name: body.name,
            slug: body.slug,
            description: body.description ?? null,
            instructions: body.instructions ?? null,
            rules: (body.rules ?? []) as Prisma.InputJsonValue,
            tools: {
              create: toolIds.map((toolId) => ({
                toolId,
                workspaceId: context.workspaceId,
              })),
            },
          },
          select: toolsetSelect,
        });
        await this.record(tx, context, 'toolset.created', created, {});
        return created;
      })
      .catch((error: unknown) => {
        throw isUniqueViolation(error) ? slugTaken() : error;
      });
    return this.view(project, row, await this.registryOf(project));
  }

  async update(
    context: WorkspaceContext,
    slug: string,
    toolsetSlug: string,
    body: UpdateToolsetInput,
  ): Promise<Toolset> {
    const project = await this.access.requireProject(context, slug, 'tools:write');
    const row = await this.prisma.$transaction(async (tx) => {
      const current = await this.find(tx, context, project.id, toolsetSlug);
      if (current.version !== body.version) {
        throw new AppException('VERSION_CONFLICT', {
          details: {
            current: this.view(project, current, await this.registryOf(project)),
          },
        });
      }
      assertSafeText(
        body.name ?? current.name,
        body.instructions !== undefined ? body.instructions : current.instructions,
      );
      const fields = (
        ['name', 'description', 'instructions', 'rules', 'toolIds'] as const
      ).filter((field) => body[field] !== undefined);
      const { count } = await tx.toolset.updateMany({
        where: {
          id: current.id,
          workspaceId: context.workspaceId,
          version: current.version,
        },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.instructions !== undefined
            ? { instructions: body.instructions }
            : {}),
          ...(body.rules !== undefined
            ? { rules: body.rules as Prisma.InputJsonValue }
            : {}),
          // Every change bumps the version: MCP cursors and caches key on it.
          version: { increment: 1 },
        },
      });
      if (count === 0) throw new AppException('VERSION_CONFLICT');
      if (body.toolIds !== undefined) {
        await this.checkTools(tx, context, project.id, body.toolIds);
        await tx.toolsetTool.deleteMany({
          where: { workspaceId: context.workspaceId, toolsetId: current.id },
        });
        await tx.toolsetTool.createMany({
          data: body.toolIds.map((toolId) => ({
            toolsetId: current.id,
            toolId,
            workspaceId: context.workspaceId,
            projectId: project.id,
          })),
        });
      }
      const updated = await this.find(tx, context, project.id, toolsetSlug);
      await this.record(tx, context, 'toolset.updated', updated, { fields });
      return updated;
    });
    return this.view(project, row, await this.registryOf(project));
  }

  /**
   * Refused while unrevoked keys, or guardrails (S13), are limited to it. (Keys fail closed anyway:
   * a key whose last toolset disappears reaches nothing, never everything.)
   */
  async remove(
    context: WorkspaceContext,
    slug: string,
    toolsetSlug: string,
  ): Promise<void> {
    const project = await this.access.requireProject(context, slug, 'tools:write');
    await this.prisma.$transaction(async (tx) => {
      const row = await this.find(tx, context, project.id, toolsetSlug);
      const keys = await tx.apiKeyToolset.count({
        where: { toolsetId: row.id, apiKeyProject: { apiKey: { revokedAt: null } } },
      });
      const policies = await guardrailsTargetingToolset(
        tx,
        context.workspaceId,
        row.id,
      );
      if (keys > 0 || policies > 0) {
        throw new AppException('TOOLSET_IN_USE', { details: { keys, policies } });
      }
      await tx.toolset.deleteMany({
        where: { id: row.id, workspaceId: context.workspaceId },
      });
      await this.record(tx, context, 'toolset.deleted', row, {});
    });
  }

  /** What a toolset with these rules and picks would serve; nothing is saved. */
  async preview(
    context: WorkspaceContext,
    slug: string,
    body: ToolsetPreviewInput,
  ): Promise<ToolsetPreviewResult> {
    const project = await this.access.requireProject(context, slug);
    const registry = await this.registryOf(project);
    const members = resolveMembers(
      registry.tools,
      (body.rules ?? []) as ToolsetRule[],
      body.toolIds ?? [],
    );
    const scores = members
      .map((m) => m.tool.qualityScore)
      .filter((score): score is number => score !== null);
    return {
      count: members.length,
      readOnlyCount: members.filter((m) => m.tool.readOnly).length,
      averageQuality: scores.length
        ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
        : null,
      availableTags: availableTags(registry.tools),
      tools: members.map(({ tool, via }) => ({
        id: tool.id,
        wireName: tool.wire.name,
        title: (tool.wire.annotations as { title?: string }).title ?? null,
        description: tool.wire.description.slice(0, PREVIEW_DESCRIPTION),
        readOnly: tool.readOnly,
        qualityScore: tool.qualityScore,
        via,
      })),
    };
  }

  // --- helpers ---------------------------------------------------------------

  private registryOf(project: ProjectRef): Promise<ToolRegistry> {
    return this.registry.get(
      project.workspaceId,
      project.id,
      project.toolsVersion,
      project.policyVersion,
    );
  }

  private async find(
    tx: Tx | PrismaService,
    context: WorkspaceContext,
    projectId: string,
    toolsetSlug: string,
  ): Promise<ToolsetRow> {
    if (!toolsetSlugSchema.safeParse(toolsetSlug).success) throw toolsetNotFound();
    const row = await tx.toolset.findFirst({
      where: { workspaceId: context.workspaceId, projectId, slug: toolsetSlug },
      select: toolsetSelect,
    });
    if (!row) throw toolsetNotFound();
    return row;
  }

  /** Picks must be tools of this project (any state: disabled ones come back). */
  private async checkTools(
    tx: Tx,
    context: WorkspaceContext,
    projectId: string,
    toolIds: string[],
  ): Promise<void> {
    if (toolIds.length === 0) return;
    const found = await tx.tool.count({
      where: { workspaceId: context.workspaceId, projectId, id: { in: toolIds } },
    });
    if (found !== toolIds.length) {
      throw new AppException('NOT_FOUND', { message: 'Tool not found' });
    }
  }

  private view(project: ProjectRef, row: ToolsetRow, registry: ToolRegistry): Toolset {
    const { rules } = parseStoredRules(row.rules);
    const pickIds = row.tools.map((t) => t.toolId);
    return {
      id: row.id,
      projectId: row.projectId,
      name: row.name,
      slug: row.slug,
      description: row.description,
      instructions: row.instructions,
      rules,
      toolIds: pickIds,
      memberCount: resolveMembers(registry.tools, rules, pickIds).length,
      endpointPath: `/mcp/${encodeURIComponent(project.slug)}/${encodeURIComponent(row.slug)}`,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async record(
    tx: Tx,
    context: WorkspaceContext,
    action: 'toolset.created' | 'toolset.updated' | 'toolset.deleted',
    row: ToolsetRow,
    extra: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record(
      {
        action,
        workspaceId: context.workspaceId,
        target: { type: 'toolset', id: row.id },
        metadata: {
          name: row.name,
          slug: row.slug,
          projectId: row.projectId,
          ...extra,
        },
      },
      tx,
    );
  }
}

const slugTaken = () =>
  new AppException('CONFLICT', {
    message: 'Another toolset in this project already uses this slug',
  });

/** Name and instructions reach agents: same poisoning rules as tool text (TM-32). */
function assertSafeText(name: string, instructions: string | null): void {
  const critical = [
    ...textSecurityFindings(name, 'name'),
    ...(instructions ? textSecurityFindings(instructions, 'instructions') : []),
  ].filter((finding) => finding.severity === 'critical');
  if (critical.length > 0) {
    throw new AppException('TOOLSET_INSTRUCTIONS_UNSAFE', {
      details: { findings: critical.map((f) => ({ code: f.code, path: f.path })) },
    });
  }
}

function availableTags(tools: readonly RegisteredTool[]): string[] {
  const byKey = new Map<string, string>();
  for (const tool of tools) {
    for (const tag of tool.tags) {
      const key = tag.toLowerCase();
      if (!byKey.has(key)) byKey.set(key, tag);
    }
  }
  return [...byKey.values()]
    .sort((a, b) => a.localeCompare(b))
    .slice(0, MAX_PREVIEW_TAGS);
}
