import { Injectable } from '@nestjs/common';
import { Prisma } from '@specagentify/database';
import {
  type ActivityDetail,
  type ActivityExportQuery,
  type ActivityFilter,
  type ActivityItem,
  type ActivityQuery,
  type ActivityStats,
  type ActivityStatsQuery,
  MAX_EXPORT_ROWS,
  type Page,
  type PayloadState,
} from '@specagentify/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { contextCan, type WorkspaceContext } from '../authz/workspace-context';
import { SecretBoxService, secretAad } from '../common/crypto/secret-box.service';
import { AppException } from '../common/errors/app-exception';
import { keysetArgs, toPage } from '../common/pagination/keyset';
import { SEALED_KEY } from '../execution/invocation-recorder.service';
import { PrismaService } from '../prisma/prisma.service';
import { csvHeader, csvRow } from './activity-csv';

const itemSelect = {
  id: true,
  createdAt: true,
  projectId: true,
  project: { select: { id: true, slug: true, name: true } },
  toolId: true,
  toolNameSnapshot: true,
  caller: true,
  apiKeyId: true,
  userId: true,
  environmentName: true,
  ok: true,
  errorCode: true,
  errorMessage: true,
  httpStatus: true,
  durationMs: true,
  upstreamMs: true,
  requestId: true,
  appliedHooks: true,
} satisfies Prisma.ToolInvocationSelect;

type ItemRow = Prisma.ToolInvocationGetPayload<{ select: typeof itemSelect }>;

const EXPORT_BATCH = 1_000;

const notFound = () => new AppException('NOT_FOUND', { message: 'Activity not found' });

/**
 * The activity log (S12): every tool call, newest first. Metadata for anyone
 * with `activity:read`; payloads only with `activity:read:payloads`.
 */
@Injectable()
export class ActivityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secretBox: SecretBoxService,
    private readonly audit: AuditService,
  ) {}

  async list(
    context: WorkspaceContext,
    query: ActivityQuery,
  ): Promise<Page<ActivityItem>> {
    const where = await this.where(context, query);
    return this.page(context, where, query.limit, query.cursor);
  }

  async get(context: WorkspaceContext, id: string): Promise<ActivityDetail> {
    if (!z.uuid().safeParse(id).success) throw notFound();
    const row = await this.prisma.toolInvocation.findFirst({
      where: { id, workspaceId: context.workspaceId },
      select: {
        ...itemSelect,
        input: true,
        output: true,
        inputTruncated: true,
        outputTruncated: true,
      },
    });
    if (!row) throw notFound();
    const [item] = await this.withKeys(context, [row]);
    const base = {
      ...item!,
      inputTruncated: row.inputTruncated,
      outputTruncated: row.outputTruncated,
    };
    if (row.input === null && row.output === null) {
      return { ...base, payloads: 'not-logged' };
    }
    if (!contextCan(context, 'activity:read:payloads')) {
      return { ...base, payloads: 'hidden' };
    }
    try {
      return {
        ...base,
        payloads: 'shown' as PayloadState,
        input: this.open(row.id, 'input', row.input),
        output: this.open(row.id, 'output', row.output),
      };
    } catch {
      return { ...base, payloads: 'unavailable' };
    }
  }

  /**
   * CSV or JSON lines of the filtered metadata (never payloads), newest
   * first, at most 10 000 rows, read in keyset batches. The audit row is
   * written when the stream ends, with the number of rows actually sent.
   */
  async *export(
    context: WorkspaceContext,
    query: ActivityExportQuery,
  ): AsyncGenerator<string> {
    const { format, ...filter } = query;
    const where = await this.where(context, filter);
    let rows = 0;
    try {
      yield format === 'csv' ? csvHeader() : '[';
      let cursor: string | undefined;
      while (rows < MAX_EXPORT_ROWS) {
        const page = await this.page(
          context,
          where,
          Math.min(EXPORT_BATCH, MAX_EXPORT_ROWS - rows),
          cursor,
        );
        for (const item of page.items) {
          yield format === 'csv'
            ? csvRow(item)
            : `${rows === 0 ? '' : ','}\n${JSON.stringify(item)}`;
          rows += 1;
        }
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
      if (format === 'json') yield '\n]\n';
    } finally {
      await this.audit.record({
        action: 'activity.exported',
        principal: context.principal,
        workspaceId: context.workspaceId,
        metadata: { format, rows, filter: definedOnly(filter) },
      });
    }
  }

  async stats(
    context: WorkspaceContext,
    query: ActivityStatsQuery,
  ): Promise<ActivityStats> {
    const projectId = query.projectSlug
      ? (await this.project(context, query.projectSlug)).id
      : null;
    const days = query.range === '30d' ? 30 : 7;
    const scope = Prisma.sql`"workspaceId" = ${context.workspaceId}::uuid
      AND "createdAt" >= timezone('UTC', now()) - ${days}::int * interval '1 day'
      ${projectId ? Prisma.sql`AND "projectId" = ${projectId}::uuid` : Prisma.empty}`;
    const [totals] = await this.prisma.$queryRaw<
      Array<{ calls: number; errors: number; p50: number | null; p95: number | null }>
    >`SELECT count(*)::int AS calls,
             (count(*) FILTER (WHERE NOT "ok"))::int AS errors,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY "durationMs") AS p50,
             percentile_cont(0.95) WITHIN GROUP (ORDER BY "durationMs") AS p95
      FROM "ToolInvocation" WHERE ${scope}`;
    const perDay = await this.prisma.$queryRaw<
      Array<{ day: string; calls: number; errors: number }>
    >`SELECT to_char(date_trunc('day', "createdAt"), 'YYYY-MM-DD') AS day,
             count(*)::int AS calls,
             (count(*) FILTER (WHERE NOT "ok"))::int AS errors
      FROM "ToolInvocation" WHERE ${scope}
      GROUP BY 1 ORDER BY 1`;
    const topTools = await this.prisma.$queryRaw<
      Array<{ toolId: string | null; toolName: string; calls: number; errors: number }>
    >`SELECT "toolId", max("toolNameSnapshot") AS "toolName",
             count(*)::int AS calls,
             (count(*) FILTER (WHERE NOT "ok"))::int AS errors
      FROM "ToolInvocation" WHERE ${scope}
      GROUP BY "toolId" ORDER BY calls DESC, "toolName" ASC LIMIT 10`;
    const calls = totals?.calls ?? 0;
    const errors = totals?.errors ?? 0;
    return {
      range: query.range,
      totals: {
        calls,
        errors,
        errorRate: calls === 0 ? 0 : errors / calls,
        p50Ms: totals?.p50 ?? null,
        p95Ms: totals?.p95 ?? null,
      },
      perDay,
      topTools,
    };
  }

  private async page(
    context: WorkspaceContext,
    where: Prisma.ToolInvocationWhereInput,
    limit: number,
    cursor: string | undefined,
  ): Promise<Page<ActivityItem>> {
    const page = keysetArgs({
      sortField: 'createdAt',
      direction: 'desc',
      limit,
      cursor,
    });
    const rows = await this.prisma.toolInvocation.findMany({
      where: page.where
        ? { AND: [where, page.where as Prisma.ToolInvocationWhereInput] }
        : where,
      orderBy: page.orderBy,
      take: page.take,
      select: itemSelect,
    });
    const result = toPage(rows, limit, (row) => row.createdAt);
    return {
      items: await this.withKeys(context, result.items),
      nextCursor: result.nextCursor,
    };
  }

  private async where(
    context: WorkspaceContext,
    filter: ActivityFilter,
  ): Promise<Prisma.ToolInvocationWhereInput> {
    const and: Prisma.ToolInvocationWhereInput[] = [];
    if (filter.projectSlug) {
      and.push({ projectId: (await this.project(context, filter.projectSlug)).id });
    }
    if (filter.toolId) and.push({ toolId: filter.toolId });
    if (filter.apiKeyId) and.push({ apiKeyId: filter.apiKeyId });
    if (filter.status) and.push({ ok: filter.status === 'ok' });
    if (filter.errorCode) and.push({ errorCode: filter.errorCode });
    if (filter.caller) and.push({ caller: filter.caller });
    if (filter.from) and.push({ createdAt: { gte: new Date(filter.from) } });
    if (filter.to) and.push({ createdAt: { lt: new Date(filter.to) } });
    return {
      workspaceId: context.workspaceId,
      ...(and.length > 0 ? { AND: and } : {}),
    };
  }

  /** A project of this workspace by slug, trashed ones included (their history stays). */
  private async project(
    context: WorkspaceContext,
    slug: string,
  ): Promise<{ id: string }> {
    const project = await this.prisma.project.findFirst({
      where: { workspaceId: context.workspaceId, slug },
      select: { id: true },
    });
    if (!project) throw new AppException('NOT_FOUND', { message: 'Project not found' });
    return project;
  }

  /** Rows → wire items, with the names of the keys that made the calls. */
  private async withKeys(
    context: WorkspaceContext,
    rows: ItemRow[],
  ): Promise<ActivityItem[]> {
    const ids = [
      ...new Set(rows.map((row) => row.apiKeyId).filter((id) => id !== null)),
    ];
    const keys =
      ids.length === 0
        ? []
        : await this.prisma.apiKey.findMany({
            where: { workspaceId: context.workspaceId, id: { in: ids } },
            select: { id: true, name: true },
          });
    const names = new Map(keys.map((key) => [key.id, key.name]));
    return rows.map((row) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      project: row.project,
      toolId: row.toolId,
      toolName: row.toolNameSnapshot,
      caller: row.caller,
      apiKey: row.apiKeyId
        ? { id: row.apiKeyId, name: names.get(row.apiKeyId) ?? null }
        : null,
      userId: row.userId,
      environmentName: row.environmentName,
      ok: row.ok,
      errorCode: row.errorCode,
      errorMessage: row.errorMessage,
      httpStatus: row.httpStatus,
      durationMs: row.durationMs,
      upstreamMs: row.upstreamMs,
      requestId: row.requestId,
      appliedHooks: row.appliedHooks ?? [],
    }));
  }

  /** A stored payload, decrypted when sealed (throws if it can't be opened). */
  private open(
    id: string,
    field: 'input' | 'output',
    value: Prisma.JsonValue,
  ): unknown {
    if (
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      typeof (value as Record<string, unknown>)[SEALED_KEY] === 'string'
    ) {
      const sealed = (value as Record<string, string>)[SEALED_KEY]!;
      return JSON.parse(
        this.secretBox.open(sealed, secretAad('ToolInvocation', id, field)),
      );
    }
    return value;
  }
}

function definedOnly(filter: ActivityFilter): Record<string, string> {
  return Object.fromEntries(
    Object.entries(filter).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}
