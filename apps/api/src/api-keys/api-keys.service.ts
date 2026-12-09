import { Injectable } from '@nestjs/common';
import type { Prisma } from '@specagentify/database';
import {
  type ApiKeyView,
  type CreatedApiKey,
  type CreateApiKeyInput,
  DEFAULT_API_KEY_CAPABILITIES,
  DEFAULT_API_KEY_TTL_DAYS,
  MAX_API_KEY_TTL_DAYS,
  type UpdateApiKeyInput,
} from '@specagentify/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { contextCan, type WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { PrismaService } from '../prisma/prisma.service';
import { ApiKeyAuthService } from './api-key-auth.service';
import { displayKey, generateKey } from './key-format';

type Tx = Prisma.TransactionClient;
const DAY_MS = 86_400_000;
const ROTATION_GRACE_MS = 24 * 3_600_000;

const withProjects = {
  projects: { include: { project: { select: { slug: true, name: true } } } },
} as const;
type KeyRow = Prisma.ApiKeyGetPayload<{ include: typeof withProjects }>;

function keyNotFound(): AppException {
  return new AppException('NOT_FOUND', { message: 'API key not found' });
}

/**
 * Agent API keys (S10). Not a tenant-guarded model (authentication looks keys
 * up by public id), so EVERY query here is scoped by `workspaceId` by hand.
 * Editors manage only keys they created; `apikeys:manage` manages all.
 */
@Injectable()
export class ApiKeysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: ApiKeyAuthService,
    private readonly audit: AuditService,
  ) {}

  async list(context: WorkspaceContext): Promise<ApiKeyView[]> {
    const rows = await this.prisma.apiKey.findMany({
      where: this.visible(context),
      include: withProjects,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
    return this.views(context, rows);
  }

  async create(
    context: WorkspaceContext,
    body: CreateApiKeyInput,
  ): Promise<CreatedApiKey> {
    const expiresAt = this.expiry(context, body.expiresAt);
    return this.prisma.$transaction(async (tx) => {
      const projects = await this.checkProjects(tx, context, body.projects);
      const created = await this.insert(tx, context, {
        name: body.name,
        capabilities: body.capabilities ?? DEFAULT_API_KEY_CAPABILITIES,
        expiresAt,
        projects,
      });
      await this.record(tx, context, 'apikey.created', created.row, {});
      return {
        apiKey: (await this.views(context, [created.row], tx))[0]!,
        key: created.key,
      };
    });
  }

  async update(
    context: WorkspaceContext,
    id: string,
    body: UpdateApiKeyInput,
  ): Promise<ApiKeyView> {
    return this.prisma.$transaction(async (tx) => {
      const row = await this.find(tx, context, id);
      if (row.version !== body.version) {
        throw new AppException('VERSION_CONFLICT', {
          details: { current: (await this.views(context, [row], tx))[0] },
        });
      }
      const data: Prisma.ApiKeyUpdateManyMutationInput = {};
      const fields: string[] = [];
      if (body.name !== undefined && body.name !== row.name) {
        data.name = body.name;
        fields.push('name');
      }
      if (body.capabilities) {
        data.capabilities = body.capabilities;
        fields.push('capabilities');
      }
      if (body.expiresAt !== undefined) {
        data.expiresAt = this.expiry(context, body.expiresAt);
        fields.push('expiresAt');
      }
      if (body.projects) {
        const projects = await this.checkProjects(tx, context, body.projects);
        await tx.apiKeyProject.deleteMany({
          where: { apiKeyId: row.id, workspaceId: context.workspaceId },
        });
        await tx.apiKeyProject.createMany({
          data: projects.map((p) => ({
            apiKeyId: row.id,
            workspaceId: context.workspaceId,
            ...p,
          })),
        });
        fields.push('projects');
      }
      const { count } = await tx.apiKey.updateMany({
        where: { id: row.id, workspaceId: context.workspaceId, version: row.version },
        data: { ...data, version: { increment: 1 } },
      });
      if (count === 0) throw new AppException('VERSION_CONFLICT');
      const updated = await this.find(tx, context, row.id);
      await this.record(tx, context, 'apikey.updated', updated, { fields });
      return (await this.views(context, [updated], tx))[0]!;
    });
  }

  /** New key with the same scope; the old one keeps working for 24 h. */
  async rotate(context: WorkspaceContext, id: string): Promise<CreatedApiKey> {
    return this.prisma.$transaction(async (tx) => {
      const row = await this.find(tx, context, id);
      const now = new Date();
      const graceEnd = new Date(now.getTime() + ROTATION_GRACE_MS);
      const successorExpiry = this.expiry(
        context,
        row.expiresAt === null && context.role === 'OWNER' ? null : undefined,
      );
      const created = await this.insert(tx, context, {
        name: row.name,
        capabilities: row.capabilities,
        expiresAt: successorExpiry,
        projects: row.projects.map((p) => ({
          projectId: p.projectId,
          environmentId: p.environmentId,
        })),
      });
      const { count } = await tx.apiKey.updateMany({
        where: {
          id: row.id,
          workspaceId: context.workspaceId,
          rotatedToId: null,
          revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
        data: {
          rotatedToId: created.row.id,
          expiresAt:
            row.expiresAt && row.expiresAt < graceEnd ? row.expiresAt : graceEnd,
          version: { increment: 1 },
        },
      });
      if (count === 0) throw new AppException('API_KEY_NOT_ROTATABLE');
      await this.record(tx, context, 'apikey.rotated', row, {
        successorId: created.row.id,
      });
      return {
        apiKey: (await this.views(context, [created.row], tx))[0]!,
        key: created.key,
      };
    });
  }

  async revoke(context: WorkspaceContext, id: string): Promise<ApiKeyView> {
    return this.prisma.$transaction(async (tx) => {
      const row = await this.find(tx, context, id);
      if (!row.revokedAt) {
        await tx.apiKey.updateMany({
          where: { id: row.id, workspaceId: context.workspaceId, revokedAt: null },
          data: { revokedAt: new Date(), version: { increment: 1 } },
        });
        await this.record(tx, context, 'apikey.revoked', row, {});
      }
      return (
        await this.views(context, [await this.find(tx, context, row.id)], tx)
      )[0]!;
    });
  }

  async remove(context: WorkspaceContext, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const row = await this.find(tx, context, id);
      await tx.apiKey.deleteMany({
        where: { id: row.id, workspaceId: context.workspaceId },
      });
      await this.record(tx, context, 'apikey.deleted', row, {});
    });
  }

  // --- helpers ---------------------------------------------------------------

  /** Editors only see keys they created. */
  private visible(context: WorkspaceContext): Prisma.ApiKeyWhereInput {
    return contextCan(context, 'apikeys:manage')
      ? { workspaceId: context.workspaceId }
      : { workspaceId: context.workspaceId, createdById: context.principal.userId };
  }

  private async find(tx: Tx, context: WorkspaceContext, id: string): Promise<KeyRow> {
    if (!z.uuid().safeParse(id).success) throw keyNotFound();
    const row = await tx.apiKey.findFirst({
      where: { id, ...this.visible(context) },
      include: withProjects,
    });
    if (!row) throw keyNotFound();
    return row;
  }

  /** Default 90 days, at most 365; "never" (null) for Owners only. */
  private expiry(
    context: WorkspaceContext,
    requested: string | null | undefined,
  ): Date | null {
    if (requested === undefined)
      return new Date(Date.now() + DEFAULT_API_KEY_TTL_DAYS * DAY_MS);
    if (requested === null) {
      if (context.role !== 'OWNER') {
        throw new AppException('FORBIDDEN', {
          message: 'Only owners can create keys that never expire',
        });
      }
      return null;
    }
    const at = new Date(requested);
    const now = Date.now();
    if (at.getTime() <= now || at.getTime() > now + MAX_API_KEY_TTL_DAYS * DAY_MS) {
      throw new AppException('VALIDATION_FAILED', {
        details: {
          fieldErrors: { expiresAt: ['Pick a date in the next 365 days'] },
          formErrors: [],
        },
      });
    }
    return at;
  }

  /** Projects must be live in this workspace; an environment must be the project's. */
  private async checkProjects(
    tx: Tx,
    context: WorkspaceContext,
    requested: Array<{ projectId: string; environmentId?: string | null }>,
  ): Promise<Array<{ projectId: string; environmentId: string | null }>> {
    const ids = requested.map((p) => p.projectId);
    const live = await tx.project.findMany({
      where: { id: { in: ids }, workspaceId: context.workspaceId, deletedAt: null },
      select: { id: true },
    });
    if (live.length !== new Set(ids).size) {
      throw new AppException('NOT_FOUND', { message: 'Project not found' });
    }
    for (const item of requested) {
      if (!item.environmentId) continue;
      const env = await tx.projectEnvironment.findFirst({
        where: {
          id: item.environmentId,
          projectId: item.projectId,
          workspaceId: context.workspaceId,
        },
        select: { id: true },
      });
      if (!env)
        throw new AppException('NOT_FOUND', { message: 'Environment not found' });
    }
    return requested.map((p) => ({
      projectId: p.projectId,
      environmentId: p.environmentId ?? null,
    }));
  }

  private async insert(
    tx: Tx,
    context: WorkspaceContext,
    input: {
      name: string;
      capabilities: string[];
      expiresAt: Date | null;
      projects: Array<{ projectId: string; environmentId: string | null }>;
    },
  ): Promise<{ row: KeyRow; key: string }> {
    const generated = generateKey(this.auth.mode);
    const row = await tx.apiKey.create({
      data: {
        workspaceId: context.workspaceId,
        createdById: context.principal.userId,
        name: input.name,
        publicId: generated.publicId,
        secretHash: this.auth.hash(generated.secret),
        pepperVersion: this.auth.pepperVersion,
        capabilities: input.capabilities,
        expiresAt: input.expiresAt,
        projects: {
          create: input.projects.map((p) => ({
            workspaceId: context.workspaceId,
            ...p,
          })),
        },
      },
      include: withProjects,
    });
    return { row, key: generated.key };
  }

  private async views(
    context: WorkspaceContext,
    rows: KeyRow[],
    tx: Tx | PrismaService = this.prisma,
  ): Promise<ApiKeyView[]> {
    const envIds = [
      ...new Set(
        rows
          .flatMap((r) => r.projects.map((p) => p.environmentId))
          .filter((id): id is string => id !== null),
      ),
    ];
    const environments = envIds.length
      ? await tx.projectEnvironment.findMany({
          where: { id: { in: envIds }, workspaceId: context.workspaceId },
          select: { id: true, name: true },
        })
      : [];
    const envName = new Map(environments.map((e) => [e.id, e.name]));
    const now = Date.now();
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      displayKey: displayKey(this.auth.mode, row.publicId),
      publicId: row.publicId,
      projects: row.projects.map((p) => ({
        projectId: p.projectId,
        projectSlug: p.project.slug,
        projectName: p.project.name,
        environmentId: p.environmentId,
        environmentName: p.environmentId
          ? (envName.get(p.environmentId) ?? null)
          : null,
      })),
      capabilities: row.capabilities as ApiKeyView['capabilities'],
      status: row.revokedAt
        ? 'revoked'
        : row.expiresAt && row.expiresAt.getTime() <= now
          ? 'expired'
          : row.rotatedToId
            ? 'rotated'
            : 'active',
      expiresAt: row.expiresAt?.toISOString() ?? null,
      revokedAt: row.revokedAt?.toISOString() ?? null,
      rotatedToId: row.rotatedToId,
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
      createdById: row.createdById,
      createdAt: row.createdAt.toISOString(),
      version: row.version,
    }));
  }

  private async record(
    tx: Tx,
    context: WorkspaceContext,
    action:
      | 'apikey.created'
      | 'apikey.updated'
      | 'apikey.rotated'
      | 'apikey.revoked'
      | 'apikey.deleted',
    row: KeyRow,
    extra: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record(
      {
        action,
        workspaceId: context.workspaceId,
        target: { type: 'api_key', id: row.id },
        metadata: { name: row.name, publicId: row.publicId, ...extra },
      },
      tx,
    );
  }
}
