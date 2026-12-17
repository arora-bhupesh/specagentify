import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import { Injectable } from '@nestjs/common';
import { type Prisma, type Project } from '@specagentify/database';
import {
  type BulkToolActionInput,
  type BulkToolResult,
  type ManualToolDefinition,
  MAX_EXAMPLE_BYTES,
  MAX_OVERRIDES_BYTES,
  type Page,
  READ_METHODS,
  type ToolDetail,
  type ToolOverrides,
  type ToolSummary,
  type UpdateToolInput,
  toolListQuerySchema,
} from '@specagentify/shared';
import {
  type EffectiveTool,
  type GeneratedToolLike,
  type LintFinding,
  toWireName,
  uniqueCanonicalName,
} from '@specagentify/tool-engine';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { keysetArgs, toPage } from '../common/pagination/keyset';
import { isUniqueViolation } from '../common/prisma-errors';
import { pruneEnrichment } from '../enrichment/layer';
import { layerColumn, markStale } from '../enrichment/proposal-records';
import { loadGuidance } from '../policies/policy-records';
import { hasResponseHooks } from '../hooks/engine/engine';
import { loadHooks } from '../hooks/hook-records';
import { toolPolicyBlock } from '../policies/policy-resolver';
import { PrismaService } from '../prisma/prisma.service';
import { lockProject } from '../projects/lock-project';
import {
  projectNotFound,
  ProjectAccessService,
} from '../projects/project-access.service';
import { AuthResolver } from '../upstream-auth/auth-resolver.service';
import {
  applyOverridesPatch,
  effectiveTool,
  inputArgNames,
  lintEffective,
  orphanedArgDescriptions,
  publishedTool,
  qualityScoreOf,
  toToolSummary,
  type ToolRow,
  wirePreview,
} from './effective';
import { generateManualTool, ManualToolError } from './manual-tool';

type Tx = Prisma.TransactionClient;

const toolSelect = {
  id: true,
  canonicalName: true,
  wireName: true,
  method: true,
  canonicalPath: true,
  source: true,
  enabled: true,
  removedFromSpecAt: true,
  reviewRequired: true,
  qualityScore: true,
  version: true,
  updatedAt: true,
  base: true,
  enrichment: true,
  overrides: true,
  lastImportId: true,
  manualDefinition: true,
  contentHash: true,
} satisfies Prisma.ToolSelect;

type FullRow = Prisma.ToolGetPayload<{ select: typeof toolSelect }>;

function toolNotFound(): AppException {
  return new AppException('NOT_FOUND', { message: 'Tool not found' });
}

const criticalKeys = (findings: LintFinding[]): Set<string> =>
  new Set(
    findings.filter((f) => f.severity === 'critical').map((f) => `${f.code}@${f.path}`),
  );

/** Browse, inspect, edit, create (manual) and delete a project's tools. */
@Injectable()
export class ToolsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly audit: AuditService,
    private readonly credentials: AuthResolver,
  ) {}

  async list(
    context: WorkspaceContext,
    slug: string,
    query: z.output<typeof toolListQuerySchema>,
  ): Promise<Page<ToolSummary>> {
    const project = await this.access.requireProject(context, slug);
    const byQuality = query.sort === 'quality';
    const page = keysetArgs({
      sortField: byQuality ? 'qualityScore' : 'canonicalName',
      direction: 'asc',
      limit: query.limit,
      cursor: query.cursor,
    });
    const filters: Prisma.ToolWhereInput[] = [];
    if (page.where) filters.push(page.where as Prisma.ToolWhereInput);
    if (byQuality) filters.push({ qualityScore: { not: null } });
    if (query.q) {
      filters.push({
        OR: [
          { canonicalName: { contains: query.q, mode: 'insensitive' } },
          { wireName: { contains: query.q, mode: 'insensitive' } },
          { canonicalPath: { contains: query.q, mode: 'insensitive' } },
        ],
      });
    }
    if (query.enabled !== undefined) filters.push({ enabled: query.enabled });
    if (query.status) {
      filters.push({
        removedFromSpecAt: query.status === 'removed' ? { not: null } : null,
      });
    }
    if (query.kind) {
      filters.push({
        method:
          query.kind === 'read'
            ? { in: [...READ_METHODS] }
            : { notIn: [...READ_METHODS] },
      });
    }
    if (query.reviewRequired !== undefined)
      filters.push({ reviewRequired: query.reviewRequired });
    if (query.source) filters.push({ source: query.source });
    const rows = await this.prisma.tool.findMany({
      where: { workspaceId: context.workspaceId, projectId: project.id, AND: filters },
      select: {
        ...toolSelect,
        _count: { select: { proposals: { where: { status: 'PENDING' } } } },
      },
      orderBy: page.orderBy as Prisma.ToolOrderByWithRelationInput[],
      take: page.take,
    });
    const result = toPage(rows, query.limit, (row) =>
      byQuality ? (row.qualityScore ?? 0) : row.canonicalName,
    );
    return {
      items: result.items.map(({ _count, ...row }) => ({
        ...toToolSummary(row),
        pendingSuggestions: _count.proposals,
      })),
      nextCursor: result.nextCursor,
    };
  }

  async get(
    context: WorkspaceContext,
    slug: string,
    toolId: string,
  ): Promise<ToolDetail> {
    const project = await this.access.requireProject(context, slug);
    const row = await this.find(this.prisma, context, project, toolId);
    return this.detail(context, project, row);
  }

  async update(
    context: WorkspaceContext,
    slug: string,
    toolId: string,
    body: UpdateToolInput,
  ): Promise<ToolDetail> {
    const project = await this.access.requireProject(context, slug, 'tools:write');
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, context, project);
        const row = await this.find(tx, context, project, toolId);
        if (row.version !== body.version)
          throw await this.versionConflict(context, row);
        const before = effectiveTool(row);
        const beforeLint = lintEffective(before);
        const data: Prisma.ToolUpdateManyMutationInput = {};
        const fields: string[] = [];

        let overrides = (row.overrides as ToolOverrides | null) ?? null;
        if (body.overrides) {
          if (body.overrides.hookedOutputSchema) {
            assertCompiles(body.overrides.hookedOutputSchema);
          }
          overrides = applyOverridesPatch(overrides, body.overrides);
          this.validateOverrides(before, body.overrides, overrides);
          data.overrides = overrides as Prisma.InputJsonValue;
          fields.push(...Object.keys(body.overrides));
        }
        let names = { canonicalName: row.canonicalName, wireName: row.wireName };
        if (body.canonicalName && body.canonicalName !== row.canonicalName) {
          names = await this.claimName(
            tx,
            context,
            project,
            body.canonicalName,
            row.id,
          );
          Object.assign(data, names);
          fields.push('name');
        }
        const after = effectiveTool({ ...row, ...names }, overrides);
        const afterLint = lintEffective(after);
        const introduced = [...criticalKeys(afterLint.findings)].filter(
          (key) => !criticalKeys(beforeLint.findings).has(key),
        );
        if (introduced.length > 0) {
          throw new AppException('TOOL_DEFINITION_UNSAFE', {
            details: {
              findings: afterLint.findings
                .filter((f) => introduced.includes(`${f.code}@${f.path}`))
                .map((f) => ({ code: f.code, path: f.path, message: f.message })),
            },
          });
        }
        data.qualityScore = qualityScoreOf(afterLint);

        let reviewRequired = row.reviewRequired;
        if (body.reviewed && row.reviewRequired) {
          data.reviewRequired = false;
          reviewRequired = false;
          await this.audit.record(
            {
              action: 'tool.reviewed',
              workspaceId: context.workspaceId,
              target: { type: 'tool', id: row.id },
              metadata: {
                findings: afterLint.findings
                  .filter((f) => f.severity === 'critical')
                  .map((f) => f.code)
                  .slice(0, 20),
              },
            },
            tx,
          );
        }
        if (body.enabled !== undefined && body.enabled !== row.enabled) {
          if (body.enabled && reviewRequired)
            throw new AppException('TOOL_REVIEW_REQUIRED');
          if (body.enabled && row.removedFromSpecAt) {
            throw new AppException('CONFLICT', {
              message: 'This operation is no longer in the spec',
              hint: 'Re-import a spec that contains it, or delete the tool.',
            });
          }
          data.enabled = body.enabled;
          await this.audit.record(
            {
              action: 'tool.enabled_changed',
              workspaceId: context.workspaceId,
              target: { type: 'tool', id: row.id },
              metadata: { enabled: body.enabled, count: 1 },
            },
            tx,
          );
        }
        if (Object.keys(data).length === 1 && data.qualityScore === row.qualityScore)
          return;
        await this.write(tx, context, project, row, data);
        if (fields.length > 0) {
          await this.audit.record(
            {
              action: 'tool.definition_changed',
              workspaceId: context.workspaceId,
              target: { type: 'tool', id: row.id },
              metadata: {
                fields: [...new Set(fields)],
                ...(names.canonicalName !== row.canonicalName
                  ? { renamedFrom: row.wireName, renamedTo: names.wireName }
                  : {}),
              },
            },
            tx,
          );
        }
      });
    } catch (error) {
      throw this.mapUnique(error);
    }
    return this.get(context, slug, toolId);
  }

  async bulk(
    context: WorkspaceContext,
    slug: string,
    body: BulkToolActionInput,
  ): Promise<BulkToolResult> {
    const project = await this.access.requireProject(context, slug, 'tools:write');
    const ids = [...new Set(body.toolIds)];
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, context, project);
      const rows = await tx.tool.findMany({
        where: {
          id: { in: ids },
          workspaceId: context.workspaceId,
          projectId: project.id,
        },
        select: {
          id: true,
          enabled: true,
          reviewRequired: true,
          removedFromSpecAt: true,
          source: true,
        },
      });
      const found = new Set(rows.map((r) => r.id));
      const skipped = ids
        .filter((id) => !found.has(id))
        .map((id) => ({ id, reason: 'Not found' }));
      const targets: string[] = [];
      for (const row of rows) {
        if (body.action === 'enable') {
          if (row.enabled) continue;
          if (row.reviewRequired)
            skipped.push({ id: row.id, reason: 'Review required' });
          else if (row.removedFromSpecAt)
            skipped.push({ id: row.id, reason: 'No longer in the spec' });
          else targets.push(row.id);
        } else if (body.action === 'disable') {
          if (row.enabled) targets.push(row.id);
        } else if (row.source === 'MANUAL' || row.removedFromSpecAt) {
          targets.push(row.id);
        } else {
          skipped.push({ id: row.id, reason: 'Still in the spec' });
        }
      }
      const scope = {
        id: { in: targets },
        workspaceId: context.workspaceId,
        projectId: project.id,
      };
      let changed = 0;
      if (targets.length > 0) {
        changed =
          body.action === 'delete'
            ? (await tx.tool.deleteMany({ where: scope })).count
            : (
                await tx.tool.updateMany({
                  where: scope,
                  data: {
                    enabled: body.action === 'enable',
                    version: { increment: 1 },
                  },
                })
              ).count;
      }
      if (changed > 0) {
        await this.bumpToolsVersion(tx, context, project);
        await this.audit.record(
          {
            action: body.action === 'delete' ? 'tool.deleted' : 'tool.enabled_changed',
            workspaceId: context.workspaceId,
            target: { type: 'project', id: project.id },
            metadata: { action: body.action, count: changed, skipped: skipped.length },
          },
          tx,
        );
      }
      return { changed, skipped };
    });
  }

  async createManual(
    context: WorkspaceContext,
    slug: string,
    definition: ManualToolDefinition,
  ): Promise<ToolDetail> {
    const project = await this.access.requireProject(context, slug, 'tools:write');
    const generated = this.generate(definition, project);
    let id = '';
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, context, project);
        const names = definition.name
          ? await this.claimName(tx, context, project, definition.name, null)
          : await this.generatedNames(
              tx,
              context,
              project,
              generated.canonicalName,
              `manual:${generated.sourceOperationRef}`,
            );
        const base = { ...generated, ...names };
        const lint = lintEffective(
          effectiveTool({
            base: base as unknown as Prisma.JsonValue,
            enrichment: null,
            overrides: null,
            ...names,
            enabled: true,
          }),
        );
        const tool = await tx.tool.create({
          data: {
            workspaceId: context.workspaceId,
            projectId: project.id,
            createdById: context.principal.userId,
            source: 'MANUAL',
            sourceOperationRef: null,
            contentHash: generated.contentHash,
            ...names,
            method: generated.method,
            canonicalPath: generated.canonicalPath,
            base: base as unknown as Prisma.InputJsonValue,
            manualDefinition: definition as unknown as Prisma.InputJsonValue,
            enabled: !lint.recommendDisabled,
            qualityScore: qualityScoreOf(lint),
            reviewRequired: lint.recommendDisabled,
          },
        });
        id = tool.id;
        await this.bumpToolsVersion(tx, context, project);
        await this.audit.record(
          {
            action: 'tool.created',
            workspaceId: context.workspaceId,
            target: { type: 'tool', id: tool.id },
            metadata: { source: 'MANUAL', wireName: names.wireName },
          },
          tx,
        );
      });
    } catch (error) {
      throw this.mapUnique(error);
    }
    return this.get(context, slug, id);
  }

  async updateManual(
    context: WorkspaceContext,
    slug: string,
    toolId: string,
    body: { version: number; definition: ManualToolDefinition },
  ): Promise<ToolDetail> {
    const project = await this.access.requireProject(context, slug, 'tools:write');
    const generated = this.generate(body.definition, project);
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, context, project);
        const row = await this.find(tx, context, project, toolId);
        if (row.source !== 'MANUAL') {
          throw new AppException('CONFLICT', {
            message: 'Only manual tools have a builder definition',
          });
        }
        if (row.version !== body.version)
          throw await this.versionConflict(context, row);
        const names =
          body.definition.name && body.definition.name !== row.canonicalName
            ? await this.claimName(tx, context, project, body.definition.name, row.id)
            : { canonicalName: row.canonicalName, wireName: row.wireName };
        const base = { ...generated, ...names };
        const before = lintEffective(effectiveTool(row));
        // Pruned first: AI text must not hide the new definition from lint.
        const { layer, dropped } = pruneEnrichment(
          row.base,
          base as unknown as GeneratedToolLike,
          row.enrichment,
        );
        const after = lintEffective(
          effectiveTool({
            ...row,
            ...names,
            base: base as unknown as Prisma.JsonValue,
            enrichment: layer as Prisma.JsonValue,
          }),
        );
        const introduced = [...criticalKeys(after.findings)].filter(
          (k) => !criticalKeys(before.findings).has(k),
        );
        if (introduced.length > 0) throw new AppException('TOOL_DEFINITION_UNSAFE');
        await this.write(tx, context, project, row, {
          ...names,
          base: base as unknown as Prisma.InputJsonValue,
          contentHash: generated.contentHash,
          method: generated.method,
          canonicalPath: generated.canonicalPath,
          manualDefinition: body.definition as unknown as Prisma.InputJsonValue,
          qualityScore: qualityScoreOf(after),
          enrichment: layerColumn(layer),
          ...(generated.contentHash === row.contentHash ? {} : { enrichedWith: null }),
        });
        if (generated.contentHash !== row.contentHash) {
          await markStale(tx, context.workspaceId, row.id, dropped);
        }
        await this.audit.record(
          {
            action: 'tool.definition_changed',
            workspaceId: context.workspaceId,
            target: { type: 'tool', id: row.id },
            metadata: { fields: ['definition'] },
          },
          tx,
        );
      });
    } catch (error) {
      throw this.mapUnique(error);
    }
    return this.get(context, slug, toolId);
  }

  async remove(context: WorkspaceContext, slug: string, toolId: string): Promise<void> {
    const project = await this.access.requireProject(context, slug, 'tools:write');
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, context, project);
      const row = await this.find(tx, context, project, toolId);
      if (row.source !== 'MANUAL' && !row.removedFromSpecAt) {
        throw new AppException('TOOL_NOT_DELETABLE');
      }
      await tx.tool.deleteMany({
        where: { id: row.id, workspaceId: context.workspaceId, projectId: project.id },
      });
      await this.bumpToolsVersion(tx, context, project);
      await this.audit.record(
        {
          action: 'tool.deleted',
          workspaceId: context.workspaceId,
          target: { type: 'tool', id: row.id },
          metadata: { wireName: row.wireName, source: row.source },
        },
        tx,
      );
    });
  }

  // --- helpers ---------------------------------------------------------------

  private async find(
    client: Tx | PrismaService,
    context: WorkspaceContext,
    project: Project,
    toolId: string,
  ): Promise<FullRow> {
    if (!z.uuid().safeParse(toolId).success) throw toolNotFound();
    const row = await client.tool.findFirst({
      where: { id: toolId, workspaceId: context.workspaceId, projectId: project.id },
      select: toolSelect,
    });
    if (!row) throw toolNotFound();
    return row;
  }

  private async detail(
    context: WorkspaceContext,
    project: Project,
    row: FullRow,
  ): Promise<ToolDetail> {
    const tool = effectiveTool(row);
    const lint = lintEffective(tool);
    const facts = {
      id: row.id,
      canonicalName: row.canonicalName,
      tags: [...(tool.tags ?? [])],
      readOnly: READ_METHODS.includes(row.method.toUpperCase()),
    };
    const overrides = (row.overrides as ToolOverrides | null) ?? null;
    const lastImport = row.lastImportId
      ? await this.prisma.specImport.findFirst({
          where: { id: row.lastImportId, workspaceId: context.workspaceId },
          select: { id: true, title: true, version: true, createdAt: true },
        })
      : null;
    return {
      ...toToolSummary(row as ToolRow),
      pendingSuggestions: await this.prisma.enrichmentProposal.count({
        where: { workspaceId: context.workspaceId, toolId: row.id, status: 'PENDING' },
      }),
      effective: {
        description: tool.description,
        intent: tool.intent,
        tags: tool.tags,
        deprecated: tool.deprecated,
        safety: { ...tool.safety },
        examples: Array.isArray(tool.metadata?.examples) ? tool.metadata.examples : [],
        mcpInputSchema: tool.mcpInputSchema,
        mcpOutputSchema: tool.mcpOutputSchema ?? null,
      },
      sources: tool.sources,
      overrides: overrides ?? {},
      // With its policy block (S13): exactly what `tools/list` serves.
      wirePreview: wirePreview(
        publishedTool(
          tool,
          overrides,
          hasResponseHooks(
            await loadHooks(this.prisma, context.workspaceId, project.id, {
              toolId: row.id,
              phase: 'POST',
            }),
            project.id,
            facts,
          ),
        ),
        toolPolicyBlock(
          await loadGuidance(this.prisma, context.workspaceId, project.id, row.id),
          facts,
        ).text,
      ),
      quality: { score: qualityScoreOf(lint), findings: lint.findings.slice(0, 50) },
      orphanedArgDescriptions: orphanedArgDescriptions(tool, overrides),
      lastImport: lastImport
        ? { ...lastImport, createdAt: lastImport.createdAt.toISOString() }
        : null,
      manualDefinition: row.manualDefinition ?? null,
      credential: await this.credentialFor(context, project, row.id),
    };
  }

  /** Credentials a call would use, for the project's default environment. */
  private async credentialFor(
    context: WorkspaceContext,
    project: Project,
    toolId: string,
  ): Promise<ToolDetail['credential']> {
    const environment = await this.prisma.projectEnvironment.findFirst({
      where: {
        workspaceId: context.workspaceId,
        projectId: project.id,
        isDefault: true,
      },
      select: { id: true },
    });
    return this.credentials.describe({
      workspaceId: context.workspaceId,
      projectId: project.id,
      toolId,
      environmentId: environment?.id ?? null,
    });
  }

  private validateOverrides(
    before: EffectiveTool,
    patch: NonNullable<UpdateToolInput['overrides']>,
    next: ToolOverrides,
  ): void {
    // A Map: keys include argument names (user input).
    const fieldErrors = new Map<string, string[]>();
    const args = inputArgNames(before);
    for (const [arg, description] of Object.entries(patch.argDescriptions ?? {})) {
      if (description !== null && !args.has(arg)) {
        fieldErrors.set(`argDescriptions.${arg}`, ['This tool has no such argument']);
      }
    }
    for (const [index, example] of (patch.examples ?? []).entries()) {
      if (Buffer.byteLength(JSON.stringify(example)) > MAX_EXAMPLE_BYTES) {
        fieldErrors.set(`examples.${index}`, ['Keep each example under 4 KB']);
      } else {
        const unknown = Object.keys(example).filter((key) => !args.has(key));
        if (unknown.length > 0) {
          fieldErrors.set(`examples.${index}`, [
            `Unknown arguments: ${unknown.join(', ')}`,
          ]);
        }
      }
    }
    if (Buffer.byteLength(JSON.stringify(next)) > MAX_OVERRIDES_BYTES) {
      fieldErrors.set('overrides', ['Edits are too large (32 KB maximum)']);
    }
    if (fieldErrors.size > 0) {
      throw new AppException('VALIDATION_FAILED', {
        details: { fieldErrors: Object.fromEntries(fieldErrors), formErrors: [] },
      });
    }
  }

  /** A user-chosen name: both names must be free (own names excluded). */
  private async claimName(
    tx: Tx,
    context: WorkspaceContext,
    project: Project,
    canonicalName: string,
    ownId: string | null,
  ): Promise<{ canonicalName: string; wireName: string }> {
    const taken = await this.takenNames(tx, context, project, ownId);
    const wireName = toWireName(canonicalName, new Set(), canonicalName);
    if (taken.canonical.has(canonicalName) || taken.wire.has(wireName)) {
      throw new AppException('TOOL_NAME_TAKEN');
    }
    return { canonicalName, wireName };
  }

  /** A generated name, suffixed past every name in the project (as imports do). */
  private async generatedNames(
    tx: Tx,
    context: WorkspaceContext,
    project: Project,
    base: string,
    seed: string,
  ): Promise<{ canonicalName: string; wireName: string }> {
    const taken = await this.takenNames(tx, context, project, null);
    const canonicalName = uniqueCanonicalName(base, seed, taken.canonical);
    return { canonicalName, wireName: toWireName(canonicalName, taken.wire, seed) };
  }

  private async takenNames(
    tx: Tx,
    context: WorkspaceContext,
    project: Project,
    ownId: string | null,
  ): Promise<{ canonical: Set<string>; wire: Set<string> }> {
    const rows = await tx.tool.findMany({
      where: {
        workspaceId: context.workspaceId,
        projectId: project.id,
        ...(ownId ? { id: { not: ownId } } : {}),
      },
      select: { canonicalName: true, wireName: true },
    });
    return {
      canonical: new Set(rows.map((r) => r.canonicalName)),
      wire: new Set(rows.map((r) => r.wireName)),
    };
  }

  private generate(definition: ManualToolDefinition, project: Project) {
    try {
      return generateManualTool(definition, project);
    } catch (error) {
      if (error instanceof ManualToolError) {
        throw new AppException('VALIDATION_FAILED', {
          message: error.message,
          details: { fieldErrors: { [error.field]: [error.message] }, formErrors: [] },
        });
      }
      throw error;
    }
  }

  /** Before reading a tool to change it (see `lockProject`). */
  private async lock(
    tx: Tx,
    context: WorkspaceContext,
    project: Project,
  ): Promise<void> {
    if (!(await lockProject(tx, context.workspaceId, project.id))) {
      throw projectNotFound();
    }
  }

  /** Conditional write: same version, same project; bumps both versions. */
  private async write(
    tx: Tx,
    context: WorkspaceContext,
    project: Project,
    row: FullRow,
    data: Prisma.ToolUpdateManyMutationInput,
  ): Promise<void> {
    const { count } = await tx.tool.updateMany({
      where: {
        id: row.id,
        workspaceId: context.workspaceId,
        projectId: project.id,
        version: row.version,
      },
      data: { ...data, version: { increment: 1 } },
    });
    if (count === 0) throw await this.versionConflict(context, row);
    await this.bumpToolsVersion(tx, context, project);
  }

  private async bumpToolsVersion(
    tx: Tx,
    context: WorkspaceContext,
    project: Project,
  ): Promise<void> {
    await tx.project.updateMany({
      where: { id: project.id, workspaceId: context.workspaceId },
      data: { toolsVersion: { increment: 1 } },
    });
  }

  private async versionConflict(
    context: WorkspaceContext,
    row: FullRow,
  ): Promise<AppException> {
    const current = await this.prisma.tool.findFirst({
      where: { id: row.id, workspaceId: context.workspaceId },
      select: toolSelect,
    });
    return new AppException('VERSION_CONFLICT', {
      details: { current: current ? toToolSummary(current as ToolRow) : null },
    });
  }

  private mapUnique(error: unknown): unknown {
    return isUniqueViolation(error) ? new AppException('TOOL_NAME_TAKEN') : error;
  }
}

/**
 * A derived output schema (S14) must compile with the validator MCP clients
 * use: one that doesn't would fail every hooked call.
 */
function assertCompiles(schema: Record<string, unknown>): void {
  try {
    new AjvJsonSchemaValidator().getValidator(schema as never);
  } catch {
    throw new AppException('VALIDATION_FAILED', {
      details: {
        fieldErrors: {
          'overrides.hookedOutputSchema': ['This isn’t a valid JSON Schema'],
        },
        formErrors: [],
      },
    });
  }
}
