import { Injectable } from '@nestjs/common';
import type { AuditEvent, Prisma } from '@specagentify/database';
import {
  AUDIT_EXPORT_MAX_ROWS,
  type AuditEventView,
  type Page,
  type SecurityEventList,
  auditExportQuerySchema,
  auditQuerySchema,
  securityEventActions,
} from '@specagentify/shared';
import type { z } from 'zod';
import type { WorkspaceContext } from '../authz/workspace-context';
import { csvCell } from '../activity/activity-csv';
import { keysetArgs, toPage } from '../common/pagination/keyset';
import { PrismaService } from '../prisma/prisma.service';

type AuditQuery = z.output<typeof auditQuerySchema>;
type AuditFilters = z.output<typeof auditExportQuerySchema>;

const EXPORT_BATCH = 1_000;

export const AUDIT_CSV_COLUMNS = [
  'time',
  'action',
  'actor_type',
  'actor_id',
  'actor',
  'target_type',
  'target_id',
  'ip',
  'user_agent',
  'request_id',
  'metadata',
  'id',
] as const;

/**
 * Reads the append-only audit log of one workspace (S18). `AuditEvent` is not
 * a tenant model (workspace-less rows exist), so every query here sets
 * `workspaceId` itself. There is deliberately no update or delete.
 */
@Injectable()
export class AuditQueryService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    context: WorkspaceContext,
    query: AuditQuery,
  ): Promise<Page<AuditEventView>> {
    const page = keysetArgs({
      sortField: 'createdAt',
      direction: 'desc',
      limit: query.limit,
      cursor: query.cursor,
    });
    const filters = this.filters(query);
    if (page.where) filters.push(page.where as Prisma.AuditEventWhereInput);
    const rows = await this.prisma.auditEvent.findMany({
      where: { workspaceId: context.workspaceId, AND: filters },
      orderBy: page.orderBy as Prisma.AuditEventOrderByWithRelationInput[],
      take: page.take,
    });
    const result = toPage(rows, query.limit, (row) => row.createdAt);
    return {
      items: await this.views(context.workspaceId, result.items),
      nextCursor: result.nextCursor,
    };
  }

  /** CSV, newest first, at most `AUDIT_EXPORT_MAX_ROWS` rows. */
  async *exportCsv(
    context: WorkspaceContext,
    query: AuditFilters,
  ): AsyncGenerator<string> {
    yield `${AUDIT_CSV_COLUMNS.join(',')}\r\n`;
    let cursor: { createdAt: Date; id: string } | null = null;
    let sent = 0;
    while (sent < AUDIT_EXPORT_MAX_ROWS) {
      const filters = this.filters(query);
      if (cursor) {
        filters.push({
          OR: [
            { createdAt: { lt: cursor.createdAt } },
            { createdAt: cursor.createdAt, id: { lt: cursor.id } },
          ],
        });
      }
      const rows = await this.prisma.auditEvent.findMany({
        where: { workspaceId: context.workspaceId, AND: filters },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: Math.min(EXPORT_BATCH, AUDIT_EXPORT_MAX_ROWS - sent),
      });
      if (rows.length === 0) return;
      const views = await this.views(context.workspaceId, rows);
      yield views.map(csvLine).join('');
      sent += rows.length;
      const last = rows[rows.length - 1]!;
      cursor = { createdAt: last.createdAt, id: last.id };
      if (rows.length < EXPORT_BATCH) return;
    }
  }

  /** The caller's own security-relevant actions, across their workspaces. */
  async securityEvents(userId: string): Promise<SecurityEventList> {
    const rows = await this.prisma.auditEvent.findMany({
      where: {
        actorType: 'user',
        actorId: userId,
        action: { in: [...securityEventActions] },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
      select: {
        id: true,
        action: true,
        createdAt: true,
        ip: true,
        userAgent: true,
        workspaceId: true,
      },
    });
    const workspaceIds = [
      ...new Set(rows.flatMap((r) => (r.workspaceId ? [r.workspaceId] : []))),
    ];
    const workspaces = await this.prisma.workspace.findMany({
      where: { id: { in: workspaceIds } },
      select: { id: true, name: true },
    });
    const names = new Map(workspaces.map((w) => [w.id, w.name]));
    return {
      items: rows.map((row) => ({
        id: row.id,
        action: row.action,
        createdAt: row.createdAt.toISOString(),
        ip: row.ip,
        userAgent: row.userAgent,
        workspaceName: row.workspaceId ? (names.get(row.workspaceId) ?? null) : null,
      })),
    };
  }

  private filters(query: AuditFilters): Prisma.AuditEventWhereInput[] {
    const filters: Prisma.AuditEventWhereInput[] = [];
    if (query.actorId) filters.push({ actorId: query.actorId });
    if (query.action) filters.push({ action: query.action });
    if (query.targetType) filters.push({ targetType: query.targetType });
    if (query.targetId) filters.push({ targetId: query.targetId });
    if (query.from) filters.push({ createdAt: { gte: new Date(query.from) } });
    if (query.to) filters.push({ createdAt: { lte: new Date(query.to) } });
    return filters;
  }

  /**
   * Resolves actors to labels, scoped to this workspace: API keys by
   * workspace, users only by the ids on this page.
   */
  private async views(
    workspaceId: string,
    rows: AuditEvent[],
  ): Promise<AuditEventView[]> {
    const ids = (type: string) => [
      ...new Set(
        rows.flatMap((r) => (r.actorType === type && r.actorId ? [r.actorId] : [])),
      ),
    ];
    const userIds = ids('user').filter((id) => UUID.test(id));
    const keyIds = ids('apiKey').filter((id) => UUID.test(id));
    const [users, keys] = await Promise.all([
      userIds.length
        ? this.prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, email: true },
          })
        : [],
      keyIds.length
        ? this.prisma.apiKey.findMany({
            where: { workspaceId, id: { in: keyIds } },
            select: { id: true, name: true },
          })
        : [],
    ]);
    const labels = new Map<string, string>([
      ...users.map((u): [string, string] => [`user:${u.id}`, u.email]),
      ...keys.map((k): [string, string] => [`apiKey:${k.id}`, k.name]),
    ]);
    return rows.map((row) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      action: row.action,
      actor: {
        type: row.actorType,
        id: row.actorId,
        label:
          row.actorType === 'system'
            ? 'System'
            : (labels.get(`${row.actorType}:${row.actorId}`) ?? null),
      },
      targetType: row.targetType,
      targetId: row.targetId,
      ip: row.ip,
      userAgent: row.userAgent,
      requestId: row.requestId,
      metadata: row.metadata ?? null,
    }));
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function csvLine(event: AuditEventView): string {
  const cells: Array<string | null> = [
    event.createdAt,
    event.action,
    event.actor.type,
    event.actor.id,
    event.actor.label,
    event.targetType,
    event.targetId,
    event.ip,
    event.userAgent,
    event.requestId,
    event.metadata === null ? null : JSON.stringify(event.metadata),
    event.id,
  ];
  return `${cells.map(csvCell).join(',')}\r\n`;
}
