import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

/** Days a deleted workspace is kept before it is purged. */
export const WORKSPACE_PURGE_AFTER_DAYS = 30;
const INVOCATION_BATCH = 5_000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface WorkspacePurgeResult {
  purged: number;
  failed: number;
}

/**
 * Hard-deletes workspaces soft-deleted more than 30 days ago (S18): their S3
 * objects, then activity in batches, then the row (the rest cascades).
 * Audit rows have no FK and stay as the record of the deletion. Cross-tenant
 * by nature, so raw SQL. Every step is idempotent: a failed workspace is
 * retried by the next run.
 */
@Injectable()
export class WorkspacePurgeService {
  private readonly logger = new Logger(WorkspacePurgeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async purge(now = new Date()): Promise<WorkspacePurgeResult> {
    const cutoff = new Date(now.getTime() - WORKSPACE_PURGE_AFTER_DAYS * DAY_MS);
    const due = await this.prisma.$queryRaw<Array<{ id: string; name: string }>>`
      SELECT "id", "name" FROM "Workspace"
      WHERE "deletedAt" IS NOT NULL AND "deletedAt" < ${cutoff}
      ORDER BY "deletedAt" LIMIT 100`;
    const result: WorkspacePurgeResult = { purged: 0, failed: 0 };
    for (const workspace of due) {
      try {
        await this.purgeOne(workspace.id, workspace.name, cutoff);
        result.purged += 1;
      } catch (error) {
        result.failed += 1;
        this.logger.error(
          { err: error, workspaceId: workspace.id },
          'Workspace purge failed',
        );
      }
    }
    return result;
  }

  private async purgeOne(
    workspaceId: string,
    name: string,
    cutoff: Date,
  ): Promise<void> {
    const objects = await this.storage.deletePrefix(`workspaces/${workspaceId}/`);
    for (;;) {
      const deleted = await this.prisma.$executeRaw`
        DELETE FROM "ToolInvocation" WHERE "id" IN (
          SELECT "id" FROM "ToolInvocation" WHERE "workspaceId" = ${workspaceId}::uuid
          LIMIT ${INVOCATION_BATCH})`;
      if (deleted < INVOCATION_BATCH) break;
    }
    await this.prisma.$transaction(async (tx) => {
      const deleted = await tx.$executeRaw`
        DELETE FROM "Workspace"
        WHERE "id" = ${workspaceId}::uuid AND "deletedAt" IS NOT NULL AND "deletedAt" < ${cutoff}`;
      if (deleted === 0) return;
      await tx.auditEvent.create({
        data: {
          workspaceId,
          actorType: 'system',
          actorId: 'workspace-purge',
          action: 'workspace.purged',
          targetType: 'Workspace',
          targetId: workspaceId,
          metadata: { name, objectsDeleted: objects },
        },
      });
    });
  }
}
