import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Prisma, type Project } from '@specagentify/database';
import {
  type AuthProfile,
  authConfigSchemas,
  createAuthProfileSchema,
  OAUTH_CONNECTION_FIELDS,
  type OAuthConfig,
  type OAuthStateView,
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
import type { AppEnv } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { profileAad } from './auth-resolver.service';
import { wipedState } from './oauth/oauth-token.service';

type Tx = Prisma.TransactionClient;

/** Names for display, the OAuth state and whether a sign-in is open. */
export function profileInclude() {
  return {
    tool: { select: { wireName: true } },
    environment: { select: { name: true } },
    oauthState: true,
    oauthRequests: {
      where: { consumedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true },
      take: 1,
    },
  } satisfies Prisma.UpstreamAuthProfileInclude;
}

type ProfileRow = Prisma.UpstreamAuthProfileGetPayload<{
  include: ReturnType<typeof profileInclude>;
}>;

const iso = (date: Date | null | undefined): string | null =>
  date?.toISOString() ?? null;

/** Connection state for the UI: never a token. PENDING is derived. */
function oauthView(row: ProfileRow): OAuthStateView | null {
  if (row.type !== 'OAUTH2') return null;
  const config = row.config as { grant?: string };
  const state = row.oauthState;
  const stored = state?.status ?? 'DISCONNECTED';
  const connected = stored === 'CONNECTED';
  return {
    grant:
      config.grant === 'authorization_code'
        ? 'authorization_code'
        : 'client_credentials',
    status: !connected && row.oauthRequests.length > 0 ? 'PENDING' : stored,
    expiresAt: connected ? iso(state?.expiresAt) : null,
    scopeGranted: connected ? (state?.scopeGranted ?? null) : null,
    lastError: state?.lastError ?? null,
    lastRefreshedAt: iso(state?.lastRefreshedAt),
    connectedAt: iso(state?.connectedAt),
    retryAfter:
      state?.retryAfter && state.retryAfter.getTime() > Date.now()
        ? iso(state.retryAfter)
        : null,
  };
}

/** The only way a profile leaves the API: never the secret or tokens. */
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
    oauth: oauthView(row),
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
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  /** Seals a secret, or says the server can't store one yet. */
  private seal(secret: string, aad: string): string {
    if (!this.secretBox.isConfigured)
      throw new AppException('ENCRYPTION_NOT_CONFIGURED');
    return this.secretBox.seal(secret, aad);
  }

  async list(context: WorkspaceContext, slug: string): Promise<AuthProfile[]> {
    const project = await this.access.requireProject(context, slug);
    const rows = await this.prisma.upstreamAuthProfile.findMany({
      where: { workspaceId: context.workspaceId, projectId: project.id },
      include: profileInclude(),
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
    this.requireHttpsEndpoints(body.type, body.config);
    const id = randomUUID();
    const secret = body.secret === undefined || body.secret === '' ? null : body.secret;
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
            secretSealed: secret === null ? null : this.seal(secret, profileAad(id)),
            secretHint: secret === null ? null : this.secretBox.hint(secret),
            isActive: body.isActive,
            notes: body.notes ?? null,
            ...(body.type === 'OAUTH2'
              ? { oauthState: { create: { status: 'DISCONNECTED' } } }
              : {}),
          },
          include: profileInclude(),
        });
        await this.record(tx, context, 'credential.created', row, {
          valueChange: secret === null ? 'unchanged' : 'set',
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
        const data: Prisma.UpstreamAuthProfileUpdateManyMutationInput = {};
        const fields: string[] = [];
        let config = row.config as Record<string, unknown>;
        if (body.config !== undefined) {
          config = this.parseConfig(row.type, body.config);
          data.config = config as Prisma.InputJsonValue;
          fields.push('config');
        }
        let tokensCleared = false;
        if (row.type === 'OAUTH2') {
          tokensCleared = this.checkOAuthUpdate(row, config as OAuthConfig, body);
        }
        let secret: 'set' | 'cleared' | 'unchanged' = 'unchanged';
        if (body.secret === null) {
          data.secretSealed = null;
          data.secretHint = null;
          secret = 'cleared';
        } else if (body.secret !== undefined) {
          this.checkSecret(row.type, config, body.secret);
          data.secretSealed = this.seal(body.secret, profileAad(row.id));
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
        if (row.type === 'OAUTH2') {
          const grant = (config as OAuthConfig).grant;
          if (tokensCleared) {
            // Wipes win over an in-flight refresh (its lease is cleared).
            await tx.upstreamOAuthState.updateMany({
              where: { workspaceId: context.workspaceId, profileId: row.id },
              data: wipedState('DISCONNECTED'),
            });
          } else if (secret !== 'unchanged' && grant === 'client_credentials') {
            // A new client secret: fetch a new token (and retry after ERROR).
            await tx.upstreamOAuthState.updateMany({
              where: { workspaceId: context.workspaceId, profileId: row.id },
              data: wipedState('DISCONNECTED'),
            });
            tokensCleared = true;
          }
        }
        const updated = await this.find(tx, context, project, row.id);
        if (fields.length > 0 || secret !== 'unchanged') {
          await this.record(tx, context, 'credential.updated', updated, {
            fields,
            valueChange: secret,
            ...(tokensCleared ? { tokensCleared: true } : {}),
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
      include: profileInclude(),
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

  /** Plain-http endpoints are for local development only. */
  /** In production, OAuth endpoints must be https (other types have none). */
  private requireHttpsEndpoints(type: string, config: Record<string, unknown>): void {
    if (type !== 'OAUTH2') return;
    if (this.config.get('NODE_ENV', { infer: true }) !== 'production') return;
    const fieldErrors: Record<string, string[]> = {};
    for (const field of ['tokenUrl', 'authorizationUrl'] as const) {
      const value = config[field];
      if (typeof value === 'string' && new URL(value).protocol !== 'https:') {
        fieldErrors[`config.${field}`] = ['Use an https URL'];
      }
    }
    if (Object.keys(fieldErrors).length > 0) {
      throw new AppException('VALIDATION_FAILED', {
        details: { fieldErrors, formErrors: [] },
      });
    }
  }

  /**
   * OAuth update rules. Returns whether stored tokens must be wiped (a
   * connection setting changed). The grant can't change, and a new token URL
   * needs the client secret again: otherwise someone who can't read secrets
   * could send the stored one to a server of their choice.
   */
  private checkOAuthUpdate(
    row: ProfileRow,
    next: OAuthConfig,
    body: UpdateAuthProfileInput,
  ): boolean {
    const previous = row.config as OAuthConfig;
    const refuse = (field: string, message: string): never => {
      throw new AppException('VALIDATION_FAILED', {
        details: { fieldErrors: { [field]: [message] }, formErrors: [] },
      });
    };
    if (next.grant !== previous.grant) {
      refuse('config.grant', 'The grant type can’t change; create a new credential');
    }
    this.requireHttpsEndpoints(row.type, next);
    if (
      next.tokenUrl !== previous.tokenUrl &&
      row.secretSealed !== null &&
      (body.secret === undefined || body.secret === null)
    ) {
      refuse('secret', 'Re-enter the client secret to change the token URL');
    }
    const secretAfter =
      body.secret === undefined ? row.secretSealed !== null : Boolean(body.secret);
    if (next.grant === 'client_credentials' && !secretAfter) {
      refuse('secret', 'Client-credentials credentials need a client secret');
    }
    return OAUTH_CONNECTION_FIELDS.some(
      (field) =>
        JSON.stringify(next[field] ?? null) !== JSON.stringify(previous[field] ?? null),
    );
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
