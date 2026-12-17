import { Injectable } from '@nestjs/common';
import { type Prisma, Tool } from '@specagentify/database';
import { type ImportStats, SPEC_MAX_BYTES } from '@specagentify/shared';
import { TOOL_DEFINITION_SPEC_VERSION } from '@specagentify/tool-engine';
import { randomUUID } from 'node:crypto';
import { EnrichmentStarter } from '../enrichment/enrichment-starter.service';
import { layerColumn, markStale } from '../enrichment/proposal-records';
import { NonRetryableJobError } from '../jobs/errors';
import type { JobContext } from '../jobs/job-handler.decorator';
import type { JobTx } from '../jobs/outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  afterUpdate,
  analyzeSpec,
  type CommitChoices,
  computeImportPlan,
  enabledOnAdd,
  enabledOnChange,
  enabledOnReappear,
  type ExistingTool,
  type GenerateOptions,
  type PlannedTool,
  type PlannedUpdate,
} from './import-plan';

/** Applying ~2,000 tools in one transaction needs more than Prisma's 5 s. */
const APPLY_TIMEOUT_MS = 120_000;
const PROGRESS_EVERY = 200;

export const existingToolSelect = {
  id: true,
  source: true,
  sourceOperationRef: true,
  canonicalName: true,
  wireName: true,
  contentHash: true,
  enabled: true,
  removedFromSpecAt: true,
  enabledBeforeRemoval: true,
  reviewRequired: true,
  base: true,
  enrichment: true,
  overrides: true,
} satisfies Prisma.ToolSelect;

type ToolRow = Pick<Tool, keyof typeof existingToolSelect>;

export const toExistingTool = (row: ToolRow): ExistingTool => ({ ...row });

/**
 * Worker side of an import: re-reads the stored spec, regenerates the tools
 * (deterministic for the preview's options) and applies the diff in ONE
 * transaction, at most once per operation. Refuses if the project's tools
 * changed since the preview (the user approved a different diff).
 */
@Injectable()
export class ImportCommitService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly enrichment: EnrichmentStarter,
  ) {}

  async apply(ctx: JobContext<{ previewId: string }>): Promise<ImportStats> {
    const { workspaceId, createdById } = ctx.operation;
    const preview = await this.prisma.importPreview.findFirst({
      where: { id: ctx.input.previewId, workspaceId },
    });
    if (!preview) {
      throw new NonRetryableJobError(
        'PREVIEW_MISSING',
        'The import preview no longer exists. Run the preview again.',
      );
    }
    const options = preview.generateOptions as unknown as GenerateOptions;
    if (options.engineVersion !== TOOL_DEFINITION_SPEC_VERSION) {
      throw new NonRetryableJobError(
        'IMPORT_STALE',
        'The importer was upgraded since the preview. Run the preview again.',
      );
    }
    const choices = (preview.options ?? {}) as CommitChoices;
    const excluded = new Set(choices.excludeRefs ?? []);

    // CPU work happens before the transaction.
    const analysis = analyzeSpec(
      await this.storage.getObject(preview.objectKey, SPEC_MAX_BYTES),
      options,
    );
    const importId = randomUUID();

    const stats = await ctx.once(
      'apply',
      async (tx) => {
        const [project] = await tx.$queryRaw<{ toolsVersion: number }[]>`
          SELECT "toolsVersion" FROM "Project"
          WHERE "id" = ${preview.projectId}::uuid AND "workspaceId" = ${workspaceId}::uuid
          FOR UPDATE`;
        if (!project) {
          throw new NonRetryableJobError('PROJECT_MISSING', 'The project was deleted.');
        }
        if (project.toolsVersion !== preview.baseToolsVersion) {
          throw new NonRetryableJobError(
            'IMPORT_STALE',
            'The project’s tools changed after the preview. Run the preview again.',
          );
        }
        const existing = await tx.tool.findMany({
          where: { workspaceId, projectId: preview.projectId },
          select: existingToolSelect,
        });
        const plan = computeImportPlan(
          existing.map(toExistingTool),
          analysis.candidates,
        );
        const isIncluded = (ref: string | null): boolean => !ref || !excluded.has(ref);
        const now = new Date();
        let writes = 0;
        /** Tools with a new definition: candidates for AI suggestions. */
        const touched: string[] = [];
        let done = 0;
        const total =
          plan.added.length +
          plan.changed.length +
          plan.removed.length +
          plan.reappeared.length;
        const tick = async (): Promise<void> => {
          done += 1;
          if (done % PROGRESS_EVERY === 0) await ctx.setProgress(done, total);
        };

        const added = plan.added.filter((t) =>
          isIncluded(t.candidate.tool.sourceOperationRef),
        );
        if (added.length > 0) {
          const rows = added.map((planned) =>
            this.newTool(planned, {
              workspaceId,
              projectId: preview.projectId,
              createdById,
              importId,
              enabled: enabledOnAdd(planned.candidate, choices),
            }),
          );
          await tx.tool.createMany({ data: rows });
          touched.push(...rows.map((row) => row.id));
          writes += added.length;
        }
        for (const update of plan.changed) {
          await tick();
          if (!isIncluded(update.candidate.tool.sourceOperationRef)) continue;
          writes += await this.redefine(tx, workspaceId, update, importId, {
            enabled: enabledOnChange(update),
          });
          touched.push(update.existing.id);
        }
        for (const update of plan.reappeared) {
          await tick();
          if (!isIncluded(update.candidate.tool.sourceOperationRef)) continue;
          touched.push(update.existing.id);
          writes += await this.redefine(tx, workspaceId, update, importId, {
            enabled: enabledOnReappear(update),
            removedFromSpecAt: null,
            enabledBeforeRemoval: null,
          });
        }
        for (const tool of plan.removed) {
          await tick();
          if (!isIncluded(tool.sourceOperationRef)) continue;
          writes += await this.updateTool(tx, workspaceId, tool.id, {
            enabled: false,
            enabledBeforeRemoval: tool.enabled,
            removedFromSpecAt: now,
            lastImportId: importId,
          });
        }

        if (writes > 0) {
          await tx.project.updateMany({
            where: { id: preview.projectId, workspaceId },
            data: { toolsVersion: { increment: 1 } },
          });
        }
        await this.enrichment.afterImport(tx, {
          workspaceId,
          projectId: preview.projectId,
          createdById,
          toolIds: touched,
        });
        const result: ImportStats = {
          added: added.length,
          changed: plan.changed.filter((t) =>
            isIncluded(t.candidate.tool.sourceOperationRef),
          ).length,
          removed: plan.removed.filter((t) => isIncluded(t.sourceOperationRef)).length,
          reappeared: plan.reappeared.filter((t) =>
            isIncluded(t.candidate.tool.sourceOperationRef),
          ).length,
          unchanged: plan.unchanged,
          excluded: excluded.size,
        };
        await tx.specImport.create({
          data: {
            id: importId,
            workspaceId,
            projectId: preview.projectId,
            createdById,
            previewId: preview.id,
            title: preview.title,
            version: preview.specVersion,
            specSha256: preview.specSha256,
            objectKey: preview.objectKey,
            sourceKind: preview.sourceKind,
            sourceUrl: preview.sourceUrl,
            stats: result,
            operationId: ctx.operation.id,
          },
        });
        return result;
      },
      { timeoutMs: APPLY_TIMEOUT_MS },
    );
    await ctx.setProgress(1, 1);
    if (stats) return stats;
    // Already applied by an earlier delivery: report what it did.
    const previous = await this.prisma.specImport.findFirst({
      where: { previewId: preview.id, workspaceId },
      select: { stats: true },
    });
    return previous?.stats as ImportStats;
  }

  private newTool(
    planned: PlannedTool,
    context: {
      workspaceId: string;
      projectId: string;
      createdById: string | null;
      importId: string;
      enabled: boolean;
    },
  ): Prisma.ToolCreateManyInput & { id: string } {
    const tool = planned.candidate.tool;
    return {
      id: randomUUID(),
      workspaceId: context.workspaceId,
      projectId: context.projectId,
      createdById: context.createdById,
      source: 'OPENAPI',
      sourceOperationRef: tool.sourceOperationRef,
      lastImportId: context.importId,
      contentHash: tool.contentHash,
      canonicalName: planned.canonicalName,
      wireName: planned.wireName,
      method: tool.method,
      canonicalPath: tool.canonicalPath,
      base: {
        ...tool,
        canonicalName: planned.canonicalName,
        wireName: planned.wireName,
      } as unknown as Prisma.InputJsonValue,
      enabled: context.enabled,
      qualityScore: planned.candidate.qualityScore,
      reviewRequired: planned.candidate.reviewRequired,
    };
  }

  /** New generated definition for an existing tool; names never change. */
  private async redefine(
    tx: JobTx,
    workspaceId: string,
    update: PlannedUpdate,
    importId: string,
    data: Prisma.ToolUpdateManyMutationInput,
  ): Promise<number> {
    const tool = update.candidate.tool;
    const { layer, dropped, reviewRequired, qualityScore } = afterUpdate(update);
    const changed = tool.contentHash !== update.existing.contentHash;
    if (changed) await markStale(tx, workspaceId, update.existing.id, dropped);
    return this.updateTool(tx, workspaceId, update.existing.id, {
      base: {
        ...tool,
        canonicalName: update.canonicalName,
        wireName: update.wireName,
      } as unknown as Prisma.InputJsonValue,
      contentHash: tool.contentHash,
      method: tool.method,
      canonicalPath: tool.canonicalPath,
      lastImportId: importId,
      enrichment: layerColumn(layer),
      ...(changed ? { enrichedWith: null } : {}),
      reviewRequired,
      qualityScore,
      ...data,
    });
  }

  private async updateTool(
    tx: JobTx,
    workspaceId: string,
    id: string,
    data: Prisma.ToolUpdateManyMutationInput,
  ): Promise<number> {
    const { count } = await tx.tool.updateMany({
      where: { id, workspaceId },
      data: { ...data, version: { increment: 1 } },
    });
    return count;
  }
}
