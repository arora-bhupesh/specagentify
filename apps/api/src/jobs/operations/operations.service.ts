import { Injectable } from '@nestjs/common';
import type { Operation as OperationRow, Prisma } from '@specagentify/database';
import type {
  Operation,
  OperationDetail,
  OperationProgress,
  Page,
} from '@specagentify/shared';
import {
  operationProgressSchema,
  operationListQuerySchema,
} from '@specagentify/shared';
import { z } from 'zod';
import { AuditService } from '../../audit/audit.service';
import type { WorkspaceContext } from '../../authz/workspace-context';
import { AppException } from '../../common/errors/app-exception';
import { keysetArgs, toPage } from '../../common/pagination/keyset';
import { PrismaService } from '../../prisma/prisma.service';
import { ProjectAccessService } from '../../projects/project-access.service';
import { DEFAULT_JOBS_TIMINGS } from '../jobs-timings';
import { OperationLifecycleService } from '../operation-lifecycle.service';

type OperationListQuery = z.output<typeof operationListQuerySchema>;

const withProject = { project: { select: { slug: true } } } as const;
export type OperationWithProject = Prisma.OperationGetPayload<{
  include: typeof withProject;
}>;

const MAX_CHILDREN = 100;

function operationNotFound(): AppException {
  return new AppException('NOT_FOUND', {
    message: 'Operation not found',
    hint: 'It may have been removed by the retention policy.',
  });
}

/** The Operations ledger API: read, retry, requeue, cancel. */
@Injectable()
export class OperationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly lifecycle: OperationLifecycleService,
    private readonly audit: AuditService,
  ) {}

  /** Newest first. */
  async list(
    context: WorkspaceContext,
    query: OperationListQuery,
  ): Promise<Page<Operation>> {
    const page = keysetArgs({
      sortField: 'queuedAt',
      direction: 'desc',
      limit: query.limit,
      cursor: query.cursor,
    });
    const filters: Prisma.OperationWhereInput[] = [];
    if (page.where) filters.push(page.where as Prisma.OperationWhereInput);
    if (query.projectSlug) {
      const project = await this.access.requireProject(context, query.projectSlug);
      filters.push({ projectId: project.id });
    }
    if (query.type) filters.push({ type: query.type });
    if (query.status) filters.push({ status: query.status });
    if (query.deadLettered !== undefined) {
      filters.push({ deadLetteredAt: query.deadLettered ? { not: null } : null });
    }
    const rows = await this.prisma.operation.findMany({
      where: { workspaceId: context.workspaceId, AND: filters },
      include: withProject,
      orderBy: page.orderBy as Prisma.OperationOrderByWithRelationInput[],
      take: page.take,
    });
    const result = toPage(rows, query.limit, (row) => row.queuedAt);
    return { items: result.items.map(toOperation), nextCursor: result.nextCursor };
  }

  async get(context: WorkspaceContext, id: string): Promise<OperationDetail> {
    const operation = await this.load(context, id);
    const children = await this.prisma.operation.findMany({
      where: { workspaceId: context.workspaceId, parentId: operation.id },
      include: withProject,
      orderBy: [{ queuedAt: 'asc' }, { id: 'asc' }],
      take: MAX_CHILDREN,
    });
    return {
      ...toOperation(operation),
      input: operation.input ?? null,
      output: operation.output ?? null,
      children: children.map(toOperation),
    };
  }

  /** FAILED (not dead-lettered) → a fresh attempt. */
  async retry(context: WorkspaceContext, id: string): Promise<OperationDetail> {
    return this.restart(context, id, false);
  }

  /** Dead-lettered → a fresh attempt. Owners and admins only (route guard). */
  async requeue(context: WorkspaceContext, id: string): Promise<OperationDetail> {
    return this.restart(context, id, true);
  }

  /**
   * QUEUED → CANCELLED now. RUNNING → `cancelRequested` (the job stops at its
   * next checkpoint), or CANCELLED straight away if its worker is gone.
   */
  async cancel(context: WorkspaceContext, id: string): Promise<OperationDetail> {
    const operation = await this.load(context, id);
    const scope = { id: operation.id, workspaceId: context.workspaceId };
    const cancelled = await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const finished = {
        status: 'CANCELLED' as const,
        cancelRequested: true,
        finishedAt: now,
        heartbeatAt: null,
      };
      let { count } = await tx.operation.updateMany({
        where: { ...scope, status: 'QUEUED' },
        data: finished,
      });
      if (count === 0) {
        const staleBefore = new Date(now.getTime() - DEFAULT_JOBS_TIMINGS.leaseMs);
        ({ count } = await tx.operation.updateMany({
          where: { ...scope, status: 'RUNNING', heartbeatAt: { lt: staleBefore } },
          data: finished,
        }));
      }
      if (count === 0) {
        ({ count } = await tx.operation.updateMany({
          where: { ...scope, status: 'RUNNING' },
          data: { cancelRequested: true },
        }));
      }
      if (count === 0) return false;
      await this.audit.record(
        {
          action: 'operation.cancelled',
          workspaceId: context.workspaceId,
          target: { type: 'operation', id: operation.id },
          metadata: { type: operation.type, status: operation.status },
        },
        tx,
      );
      return true;
    });
    if (!cancelled) throw new AppException('OPERATION_NOT_CANCELLABLE');
    return this.get(context, id);
  }

  private async restart(
    context: WorkspaceContext,
    id: string,
    deadLettered: boolean,
  ): Promise<OperationDetail> {
    const operation = await this.load(context, id);
    const restarted = await this.prisma.$transaction(async (tx) => {
      const ok = await this.lifecycle.restart(tx, operation, { deadLettered });
      if (ok) {
        await this.audit.record(
          {
            action: deadLettered ? 'operation.requeued' : 'operation.retried',
            workspaceId: context.workspaceId,
            target: { type: 'operation', id: operation.id },
            metadata: { type: operation.type, attempt: operation.attempt + 1 },
          },
          tx,
        );
      }
      return ok;
    });
    if (!restarted) {
      throw new AppException('OPERATION_NOT_RETRYABLE', {
        message:
          !deadLettered && operation.deadLetteredAt
            ? 'This operation ran out of retries'
            : deadLettered
              ? 'Only operations that ran out of retries can be requeued'
              : undefined,
        hint:
          !deadLettered && operation.deadLetteredAt
            ? 'Ask an owner or admin to requeue it.'
            : undefined,
      });
    }
    return this.get(context, id);
  }

  private async load(
    context: WorkspaceContext,
    id: string,
  ): Promise<OperationWithProject> {
    if (!z.uuid().safeParse(id).success) throw operationNotFound();
    const operation = await this.prisma.operation.findFirst({
      where: { id, workspaceId: context.workspaceId },
      include: withProject,
    });
    if (!operation) throw operationNotFound();
    return operation;
  }
}

/** Wire shape of an operation row (with its project's slug, if any). */
export function toOperation(row: OperationWithProject): Operation {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    summary: row.summary,
    projectId: row.projectId,
    projectSlug: row.project?.slug ?? null,
    parentId: row.parentId,
    progress: parseProgress(row.progress),
    attempt: row.attempt,
    cancelRequested: row.cancelRequested,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    toolCount: row.toolCount,
    promptTokens: row.promptTokens,
    completionTokens: row.completionTokens,
    costMicroUsd: row.costMicroUsd,
    durationMs: row.durationMs,
    createdById: row.createdById,
    queuedAt: row.queuedAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    deadLetteredAt: row.deadLetteredAt?.toISOString() ?? null,
  };
}

function parseProgress(value: OperationRow['progress']): OperationProgress | null {
  const parsed = operationProgressSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
