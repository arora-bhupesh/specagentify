import { Injectable } from '@nestjs/common';
import { type Prisma, type Project } from '@specagentify/database';
import {
  type AuthProfile,
  authConfigSchemas,
  createAuthProfileSchema,
  secretSchemaFor,
  type UpdateAuthProfileInput,
} from '@specagentify/shared';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { WorkspaceContext } from '../authz/workspace-context';
import { SecretBoxService } from '../common/crypto/secret-box.service';
import { AppException } from '../common/errors/app-exception';
import { isUniqueViolation } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { profileAad } from './auth-resolver.service';

type Tx = Prisma.TransactionClient;

const withNames = {
  tool: { select: { wireName: true } },
  environment: { select: { name: true } },
} as const;

type ProfileRow = Prisma.UpstreamAuthProfileGetPayload<{ include: typeof withNames }>;

/** The only way a profile leaves the API: never the secret. */
export function toAuthProfile(row: ProfileRow): AuthProfile {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    config: row.config as Record<string, unknown>,
    hasSecret: row.secretSealed !== null,
    secretHint: row.secretHint,
    toolId: row.toolId,
    toolName: row.tool?.wireName ?? null,
    environmentId: row.environmentId,
    environmentName: row.environment?.name ?? null,
    isActive: row.isActive,
    notes: row.notes,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function profileNotFound(): AppException {
  return new AppException('NOT_FOUND', { message: 'Credential not found' });
}

/** Stores upstream credentials, sealed; secrets are write-only (SEC-DATA-04). */
@Injectable()
export class UpstreamAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly secretBox: SecretBoxService,
    private readonly audit: AuditService,
  ) {}

  async list(context: WorkspaceContext, slug: string): Promise<AuthProfile[]> {
    const project = await this.access.requireProject(context, slug);
    const rows = await this.prisma.upstreamAuthProfile.findMany({
      where: { workspaceId: context.workspaceId, projectId: project.id },
      include: withNames,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toAuthProfile);
  }

  async create(
    context: WorkspaceContext,
    slug: string,
    body: z.output<typeof createAuthProfileSchema>,
  ): Promise<AuthProfile> {
    const project = await this.access.requireProject(
      context,
      slug,
      'credentials:write',
    );
    const id = randomUUID();
    return this.guard(async () =>
      this.prisma.$transaction(async (tx) => {
        await this.checkScope(
          tx,
          context,
          project,
          body.toolId ?? null,
          body.environmentId ?? null,
        );
        const row = await tx.upstreamAuthProfile.create({
          data: {
            id,
            workspaceId: context.workspaceId,
            projectId: project.id,
            createdById: context.principal.userId,
            toolId: body.toolId ?? null,
            environmentId: body.environmentId ?? null,
            name: body.name,
            type: body.type,
            config: body.config as Prisma.InputJsonValue,
            secretSealed: this.secretBox.seal(body.secret, profileAad(id)),
            secretHint: this.secretBox.hint(body.secret),
            isActive: body.isActive,
            notes: body.notes ?? null,
          },
          include: withNames,
        });
        await this.record(tx, context, 'credential.created', row, {
          valueChange: 'set',
        });
        return toAuthProfile(row);
      }),
    );
  }

  async update(
    context: WorkspaceContext,
    slug: string,
    profileId: string,
    body: UpdateAuthProfileInput,
  ): Promise<AuthProfile> {
    const project = await this.access.requireProject(
      context,
      slug,
      'credentials:write',
    );
    return this.guard(async () =>
      this.prisma.$transaction(async (tx) => {
        const row = await this.find(tx, context, project, profileId);
        if (row.version !== body.version) {
          throw new AppException('VERSION_CONFLICT', {
            details: { current: toAuthProfile(row) },
          });
        }
        if (row.type === 'OAUTH2') {
          throw new AppException('CONFLICT', {
            message: 'OAuth credentials are managed by the OAuth flow',
          });
        }
        const data: Prisma.UpstreamAuthProfileUpdateManyMutationInput = {};
        const fields: string[] = [];
        let config = row.config as Record<string, unknown>;
        if (body.config !== undefined) {
          config = this.parseConfig(row.type, body.config);
          data.config = config as Prisma.InputJsonValue;
          fields.push('config');
        }
        let secret: 'set' | 'cleared' | 'unchanged' = 'unchanged';
        if (body.secret === null) {
          data.secretSealed = null;
          data.secretHint = null;
          secret = 'cleared';
        } else if (body.secret !== undefined) {
          this.checkSecret(row.type, config, body.secret);
          data.secretSealed = this.secretBox.seal(body.secret, profileAad(row.id));
          data.secretHint = this.secretBox.hint(body.secret);
          secret = 'set';
        }
        if (body.name !== undefined && body.name !== row.name) {
          data.name = body.name;
          fields.push('name');
        }
        if (body.notes !== undefined) {
          data.notes = body.notes;
          fields.push('notes');
        }
        const toolId = body.toolId === undefined ? row.toolId : body.toolId;
        const environmentId =
          body.environmentId === undefined ? row.environmentId : body.environmentId;
        if (toolId !== row.toolId || environmentId !== row.environmentId) {
          await this.checkScope(tx, context, project, toolId, environmentId);
          fields.push('scope');
        }
        const { count } = await tx.upstreamAuthProfile.updateMany({
          where: {
            id: row.id,
            workspaceId: context.workspaceId,
            projectId: project.id,
            version: row.version,
          },
          data: {
            ...data,
            ...(toolId !== row.toolId ? { toolId } : {}),
            ...(environmentId !== row.environmentId ? { environmentId } : {}),
            ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
            version: { increment: 1 },
          },
        });
        if (count === 0) {
          throw new AppException('VERSION_CONFLICT', {
            details: { current: toAuthProfile(row) },
          });
        }
        const updated = await this.find(tx, context, project, row.id);
        if (fields.length > 0 || secret !== 'unchanged') {
          await this.record(tx, context, 'credential.updated', updated, {
            fields,
            valueChange: secret,
          });
        }
        if (body.isActive !== undefined && body.isActive !== row.isActive) {
          await this.record(
            tx,
            context,
            body.isActive ? 'credential.activated' : 'credential.deactivated',
            updated,
            {},
          );
        }
        return toAuthProfile(updated);
      }),
    );
  }

  async remove(
    context: WorkspaceContext,
    slug: string,
    profileId: string,
  ): Promise<void> {
    const project = await this.access.requireProject(
      context,
      slug,
      'credentials:write',
    );
    await this.prisma.$transaction(async (tx) => {
      const row = await this.find(tx, context, project, profileId);
      await tx.upstreamAuthProfile.deleteMany({
        where: { id: row.id, workspaceId: context.workspaceId, projectId: project.id },
      });
      await this.record(tx, context, 'credential.deleted', row, {});
    });
  }

  // --- helpers ---------------------------------------------------------------

  private async find(
    tx: Tx,
    context: WorkspaceContext,
    project: Project,
    profileId: string,
  ): Promise<ProfileRow> {
    if (!z.uuid().safeParse(profileId).success) throw profileNotFound();
    const row = await tx.upstreamAuthProfile.findFirst({
      where: { id: profileId, workspaceId: context.workspaceId, projectId: project.id },
      include: withNames,
    });
    if (!row) throw profileNotFound();
    return row;
  }

  /** The tool / environment must belong to this project (else: not found). */
  private async checkScope(
    tx: Tx,
    context: WorkspaceContext,
    project: Project,
    toolId: string | null,
    environmentId: string | null,
  ): Promise<void> {
    if (toolId) {
      const tool = await tx.tool.findFirst({
        where: { id: toolId, workspaceId: context.workspaceId, projectId: project.id },
        select: { id: true },
      });
      if (!tool) throw new AppException('NOT_FOUND', { message: 'Tool not found' });
    }
    if (environmentId) {
      const environment = await tx.projectEnvironment.findFirst({
        where: {
          id: environmentId,
          workspaceId: context.workspaceId,
          projectId: project.id,
        },
        select: { id: true },
      });
      if (!environment)
        throw new AppException('NOT_FOUND', { message: 'Environment not found' });
    }
  }

  private parseConfig(
    type: ProfileRow['type'],
    config: unknown,
  ): Record<string, unknown> {
    if (type === 'OAUTH2') throw new AppException('CONFLICT');
    const result = authConfigSchemas[type].safeParse(config);
    if (!result.success) {
      throw new AppException('VALIDATION_FAILED', {
        details: {
          fieldErrors: { config: result.error.issues.map((issue) => issue.message) },
          formErrors: [],
        },
      });
    }
    return result.data as Record<string, unknown>;
  }

  private checkSecret(
    type: ProfileRow['type'],
    config: Record<string, unknown>,
    secret: string,
  ): void {
    if (type === 'OAUTH2') return;
    const result = secretSchemaFor(type, config as { in?: string }).safeParse(secret);
    if (!result.success) {
      throw new AppException('VALIDATION_FAILED', {
        details: {
          fieldErrors: { secret: result.error.issues.map((issue) => issue.message) },
          formErrors: [],
        },
      });
    }
  }

  private async record(
    tx: Tx,
    context: WorkspaceContext,
    action:
      | 'credential.created'
      | 'credential.updated'
      | 'credential.deleted'
      | 'credential.activated'
      | 'credential.deactivated',
    row: ProfileRow,
    extra: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record(
      {
        action,
        workspaceId: context.workspaceId,
        target: { type: 'upstream_auth_profile', id: row.id },
        metadata: {
          name: row.name,
          type: row.type,
          scope: row.toolId ? 'tool' : 'project',
          environment: row.environmentId ? 'one' : 'all',
          ...extra,
        },
      },
      tx,
    );
  }

  /** Unique violations: the name or the one-active-per-scope rule. */
  private async guard<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (isUniqueViolation(error)) {
        const target = String(
          (error as { meta?: { target?: unknown } }).meta?.target ?? '',
        );
        throw target.includes('name')
          ? new AppException('CONFLICT', {
              message: 'A credential with this name already exists',
            })
          : new AppException('CREDENTIAL_SCOPE_TAKEN');
      }
      throw error;
    }
  }
}
