import { Injectable } from '@nestjs/common';
import type { Prisma } from '@specagentify/database';
import {
  type CommitImportInput,
  IMPORT_PREVIEW_TTL_MINUTES,
  type ImportCounts,
  type ImportDiagnostic,
  type ImportDiffItem,
  type ImportPreview,
  type ImportServer,
  type ImportSource,
  type ImportSourceKind,
  type Operation,
  type SpecImport,
  specImportSchema,
} from '@specagentify/shared';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { OutboxService } from '../jobs/outbox.service';
import { toOperation } from '../jobs/operations/operations.service';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { StorageService } from '../storage/storage.service';
import { existingToolSelect, toExistingTool } from './import-commit.service';
import { importCommitJob } from './import-jobs';
import {
  analyzeSpec,
  computeImportPlan,
  enabledOnAdd,
  enabledOnChange,
  enabledOnReappear,
  generateOptionsFor,
  removedDiffItem,
  toDiffItem,
} from './import-plan';
import { normalizedBytes, parseSpecText, SpecInvalidError } from './spec-parse';
import { SpecLoaderService } from './spec-loader.service';

/** What the preview row keeps (no spec text beyond names and summaries). */
interface StoredDiff {
  counts: ImportCounts;
  added: ImportDiffItem[];
  changed: ImportDiffItem[];
  removed: ImportDiffItem[];
  reappeared: ImportDiffItem[];
  diagnostics: ImportDiagnostic[];
  servers: ImportServer[];
  enabledAfterImport: number;
}

const HISTORY_LIMIT = 50;

function previewNotFound(): AppException {
  return new AppException('NOT_FOUND', {
    message: 'Import preview not found',
    hint: 'Run the preview again.',
  });
}

/** API side of imports: preview (synchronous), commit request, history. */
@Injectable()
export class ImportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly loader: SpecLoaderService,
    private readonly storage: StorageService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
  ) {}

  async preview(
    context: WorkspaceContext,
    slug: string,
    source: ImportSource,
  ): Promise<ImportPreview> {
    const project = await this.access.requireProject(context, slug, 'import:run');
    const loaded = await this.loader.load(context.workspaceId, source);
    let bytes: Buffer;
    try {
      bytes = normalizedBytes(parseSpecText(loaded.text).document);
    } catch (error) {
      if (error instanceof SpecInvalidError) {
        throw new AppException('SPEC_INVALID', { message: error.message });
      }
      throw error;
    }
    const sha = createHash('sha256').update(bytes).digest('hex');
    const objectKey = `workspaces/${context.workspaceId}/specs/${project.id}/${sha}.json`;
    await this.storage.putObject(objectKey, bytes, 'application/json');

    const generateOptions = generateOptionsFor(project);
    // Generated from the stored bytes, exactly as the worker will.
    const analysis = analyzeSpec(bytes, generateOptions);
    const existing = await this.prisma.tool.findMany({
      where: { workspaceId: context.workspaceId, projectId: project.id },
      select: existingToolSelect,
    });
    const plan = computeImportPlan(existing.map(toExistingTool), analysis.candidates);
    const environmentCount = await this.prisma.projectEnvironment.count({
      where: { workspaceId: context.workspaceId, projectId: project.id },
    });
    const currentlyEnabled = existing.filter((t) => t.enabled).length;
    const diff: StoredDiff = {
      counts: {
        added: plan.added.length,
        changed: plan.changed.length,
        removed: plan.removed.length,
        reappeared: plan.reappeared.length,
        unchanged: plan.unchanged,
      },
      added: plan.added.map(toDiffItem),
      changed: plan.changed.map(toDiffItem),
      removed: plan.removed.map(removedDiffItem),
      reappeared: plan.reappeared.map(toDiffItem),
      diagnostics: analysis.diagnostics,
      servers: analysis.servers,
      enabledAfterImport:
        currentlyEnabled +
        plan.added.filter((t) => enabledOnAdd(t.candidate, {})).length +
        plan.reappeared.filter(enabledOnReappear).length -
        plan.changed.filter((t) => t.existing.enabled && !enabledOnChange(t)).length -
        plan.removed.filter((t) => t.enabled).length,
    };
    const row = await this.prisma.importPreview.create({
      data: {
        workspaceId: context.workspaceId,
        projectId: project.id,
        createdById: context.principal.userId,
        specSha256: sha,
        objectKey,
        sourceKind: loaded.sourceKind,
        sourceUrl: loaded.sourceUrl,
        title: analysis.title,
        specVersion: analysis.version,
        generateOptions: generateOptions as unknown as Prisma.InputJsonValue,
        diff: diff as unknown as Prisma.InputJsonValue,
        baseToolsVersion: project.toolsVersion,
        expiresAt: new Date(Date.now() + IMPORT_PREVIEW_TTL_MINUTES * 60_000),
      },
    });
    return {
      previewId: row.id,
      expiresAt: row.expiresAt.toISOString(),
      sourceKind: loaded.sourceKind,
      title: row.title,
      specVersion: row.specVersion,
      ...diff,
      hasEnvironment: environmentCount > 0,
    };
  }

  /** Validates the preview is still current and enqueues the apply job. */
  async commit(
    context: WorkspaceContext,
    slug: string,
    previewId: string,
    body: CommitImportInput,
  ): Promise<Operation> {
    const project = await this.access.requireProject(context, slug, 'import:run');
    if (!z.uuid().safeParse(previewId).success) throw previewNotFound();
    const operation = await this.prisma.$transaction(async (tx) => {
      // One commit at a time per project (namespaced key; released at commit).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`import:${project.id}`}))`;
      const preview = await tx.importPreview.findFirst({
        where: {
          id: previewId,
          workspaceId: context.workspaceId,
          projectId: project.id,
        },
      });
      if (!preview) throw previewNotFound();
      if (preview.committedAt) {
        throw new AppException('CONFLICT', {
          message: 'This preview was already imported',
          hint: 'See Operations for its progress, or run a new preview.',
        });
      }
      if (preview.expiresAt.getTime() < Date.now())
        throw new AppException('PREVIEW_EXPIRED');
      const current = await tx.project.findFirst({
        where: { id: project.id, workspaceId: context.workspaceId },
        select: { toolsVersion: true },
      });
      if (current?.toolsVersion !== preview.baseToolsVersion) {
        throw new AppException('PREVIEW_EXPIRED', {
          message: 'The project’s tools changed since this preview',
        });
      }
      const running = await tx.operation.count({
        where: {
          workspaceId: context.workspaceId,
          projectId: project.id,
          type: 'OPENAPI_IMPORT',
          status: { in: ['QUEUED', 'RUNNING'] },
        },
      });
      if (running > 0) throw new AppException('IMPORT_IN_PROGRESS');

      const diff = preview.diff as unknown as StoredDiff;
      const excludeRefs = [...new Set(body.excludeRefs ?? [])];
      const known = new Set(
        [...diff.added, ...diff.changed, ...diff.removed, ...diff.reappeared].map(
          (i) => i.ref,
        ),
      );
      const unknown = excludeRefs.filter((ref) => !known.has(ref));
      if (unknown.length > 0) {
        throw new AppException('VALIDATION_FAILED', {
          message: 'Some excluded operations are not part of this preview',
          details: {
            fieldErrors: {
              excludeRefs: [`Unknown: ${unknown.slice(0, 5).join(', ')}`],
            },
            formErrors: [],
          },
        });
      }

      const operation = await this.outbox.enqueue(
        tx,
        importCommitJob,
        { previewId: preview.id },
        {
          workspaceId: context.workspaceId,
          projectId: project.id,
          createdById: context.principal.userId,
          summary: preview.title ? `Import ${preview.title}` : 'OpenAPI import',
        },
      );
      await tx.importPreview.updateMany({
        where: { id: preview.id, workspaceId: context.workspaceId },
        data: {
          committedAt: new Date(),
          operationId: operation.id,
          options: { enableNewTools: body.enableNewTools ?? true, excludeRefs },
        },
      });
      await this.audit.record(
        {
          action: 'import.committed',
          workspaceId: context.workspaceId,
          target: { type: 'project', id: project.id },
          metadata: {
            previewId: preview.id,
            operationId: operation.id,
            ...diff.counts,
            excluded: excludeRefs.length,
          },
        },
        tx,
      );
      return operation;
    });
    return toOperation({ ...operation, project: { slug: project.slug } });
  }

  async history(context: WorkspaceContext, slug: string): Promise<SpecImport[]> {
    const project = await this.access.requireProject(context, slug);
    const rows = await this.prisma.specImport.findMany({
      where: { workspaceId: context.workspaceId, projectId: project.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: HISTORY_LIMIT,
    });
    return rows.map((row) =>
      specImportSchema.parse({
        id: row.id,
        title: row.title,
        version: row.version,
        sourceKind: row.sourceKind as ImportSourceKind,
        sourceUrl: row.sourceUrl,
        stats: row.stats,
        operationId: row.operationId,
        createdAt: row.createdAt.toISOString(),
      }),
    );
  }
}
