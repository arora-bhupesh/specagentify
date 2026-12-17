import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Workspace, WorkspaceMember } from '@specagentify/database';
import {
  type AuthUser,
  type CreateWorkspaceInput,
  MAX_OWNED_TEAM_WORKSPACES,
  permissionsFor,
  type Session,
  slugify,
  type UpdateWorkspaceInput,
  type WorkspaceView,
} from '@specagentify/shared';
import { randomBytes } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import type { Principal, UserPrincipal } from '../auth/principal';
import type { WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { lockWorkspace } from '../members/workspace-lock';
import type { AppEnv } from '../config/env';
import { llmSettings } from '../enrichment/llm/llm-config';
import { PrismaService } from '../prisma/prisma.service';
import { wipedState } from '../upstream-auth/oauth/oauth-token.service';
import { AccountService, toAuthUser } from './account.service';
import { aiAllowed, requiresMfa } from './workspace-settings';

type Membership = WorkspaceMember & { workspace: Workspace };

export function toWorkspaceView(membership: Membership): WorkspaceView {
  const { workspace, role } = membership;
  return {
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    // Personal to *this* member (a guest sees someone else's personal workspace).
    personal: workspace.personalOwnerId === membership.userId,
    role,
    permissions: permissionsFor(role),
    settings: {
      requireMfa: requiresMfa(workspace.settings),
      aiEnrichment: aiAllowed(workspace.settings),
    },
    version: workspace.version,
    createdAt: workspace.createdAt.toISOString(),
  };
}

/** Personal workspace first, then by name. */
function byPersonalThenName(a: WorkspaceView, b: WorkspaceView): number {
  if (a.personal !== b.personal) return a.personal ? -1 : 1;
  return a.name.localeCompare(b.name);
}

@Injectable()
export class WorkspacesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly account: AccountService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  async listForUser(userId: string): Promise<WorkspaceView[]> {
    const memberships = await this.prisma.workspaceMember.findMany({
      where: { userId, workspace: { deletedAt: null } },
      include: { workspace: true },
    });
    return memberships.map(toWorkspaceView).sort(byPersonalThenName);
  }

  /** Boot payload for the web: provisions on first call. */
  async session(user: AuthUser, principal: Principal): Promise<Session> {
    const account = await this.account.ensureAccount(user, principal);
    const workspaces = await this.listForUser(account.user.id);
    const remembered = workspaces.find((w) => w.id === account.user.lastWorkspaceId);
    return {
      user: toAuthUser(account.user),
      workspaces,
      defaultWorkspaceId: remembered?.id ?? account.personalWorkspaceId,
      aal: principal.kind === 'user' ? principal.aal : null,
      aiProvider: llmSettings(this.config)?.provider ?? null,
    };
  }

  /** A new team workspace owned by the caller. */
  async create(
    user: AuthUser,
    principal: UserPrincipal,
    input: CreateWorkspaceInput,
  ): Promise<WorkspaceView> {
    await this.account.ensureAccount(user, principal);
    const owned = await this.prisma.workspaceMember.count({
      where: {
        userId: principal.userId,
        role: 'OWNER',
        workspace: { personalOwnerId: null, deletedAt: null },
      },
    });
    if (owned >= MAX_OWNED_TEAM_WORKSPACES) {
      throw new AppException('LIMIT_REACHED', {
        message: `You can own at most ${MAX_OWNED_TEAM_WORKSPACES} team workspaces`,
        hint: 'Delete a team workspace you no longer use.',
      });
    }
    const base = slugify(input.name).slice(0, 30) || 'team';
    const workspace = await this.prisma.$transaction(async (tx) => {
      const created = await tx.workspace.create({
        data: { name: input.name, slug: `${base}-${randomBytes(4).toString('hex')}` },
      });
      await tx.workspaceMember.create({
        data: { workspaceId: created.id, userId: principal.userId, role: 'OWNER' },
      });
      await this.audit.record(
        {
          action: 'workspace.created',
          workspaceId: created.id,
          target: { type: 'Workspace', id: created.id },
          metadata: { name: input.name, personal: false },
        },
        tx,
      );
      return created;
    });
    return toWorkspaceView({
      workspace,
      workspaceId: workspace.id,
      userId: principal.userId,
      role: 'OWNER',
      createdAt: workspace.createdAt,
    });
  }

  async get(context: WorkspaceContext): Promise<WorkspaceView> {
    const membership = await this.prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: {
          workspaceId: context.workspaceId,
          userId: context.principal.userId,
        },
      },
      include: { workspace: true },
    });
    if (!membership || membership.workspace.deletedAt) {
      throw new AppException('NOT_FOUND', { message: 'Workspace not found' });
    }
    return toWorkspaceView(membership);
  }

  async update(
    context: WorkspaceContext,
    input: UpdateWorkspaceInput,
  ): Promise<WorkspaceView> {
    const changes: Record<string, unknown> = {};
    const fields: string[] = [];
    if (input.name !== undefined) {
      changes.name = input.name;
      fields.push('name');
    }
    const principal = context.principal;
    if (
      input.settings?.requireMfa === true &&
      principal.aal !== 'aal2' &&
      !principal.isDevBypass
    ) {
      // Never let an owner lock themselves out.
      throw new AppException('MFA_REQUIRED', {
        message: 'Verify two-factor authentication before requiring it for everyone',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      if (input.settings) {
        const current = await tx.workspace.findUnique({
          where: { id: context.workspaceId },
          select: { settings: true },
        });
        // Only the keys sent change. Settings that don't parse count as
        // requiring MFA, and stay that way.
        changes.settings = {
          requireMfa: requiresMfa(current?.settings),
          aiEnrichment: aiAllowed(current?.settings),
          ...input.settings,
        };
        fields.push(...Object.keys(input.settings).map((key) => `settings.${key}`));
      }
      const { count } = await tx.workspace.updateMany({
        where: { id: context.workspaceId, version: input.version, deletedAt: null },
        data: { ...changes, version: { increment: 1 } },
      });
      if (count === 0) {
        throw new AppException('VERSION_CONFLICT', {
          details: { current: await this.get(context) },
        });
      }
      await this.audit.record(
        {
          action: 'workspace.updated',
          workspaceId: context.workspaceId,
          target: { type: 'Workspace', id: context.workspaceId },
          metadata: {
            fields,
            ...input.settings,
          },
        },
        tx,
      );
    });
    return this.get(context);
  }

  /**
   * Soft-deletes a team workspace. Secrets and access go now (keys revoked,
   * credentials destroyed, invites revoked, queued jobs cancelled); the rows
   * are purged after 30 days by `WorkspacePurgeService`.
   */
  async remove(context: WorkspaceContext, confirmName: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const workspace = await lockWorkspace(tx, context.workspaceId);
      if (workspace.personal) throw new AppException('PERSONAL_WORKSPACE');
      if (confirmName.trim() !== workspace.name) {
        throw new AppException('VALIDATION_FAILED', {
          message: 'Type the workspace name to confirm',
          details: {
            fieldErrors: { confirmName: ['Does not match the workspace name'] },
            formErrors: [],
          },
        });
      }
      const workspaceId = context.workspaceId;
      const now = new Date();
      await tx.workspace.update({
        where: { id: workspaceId },
        data: { deletedAt: now, version: { increment: 1 } },
      });
      const keys = await tx.apiKey.updateMany({
        where: { workspaceId, revokedAt: null },
        data: { revokedAt: now, version: { increment: 1 } },
      });
      const credentials = await tx.upstreamAuthProfile.updateMany({
        where: { workspaceId },
        data: { secretSealed: null, secretHint: null, isActive: false },
      });
      // OAuth tokens and open sign-ins (S08); clearing the lease voids any
      // refresh in flight.
      const oauth = await tx.upstreamOAuthState.updateMany({
        where: { workspaceId },
        data: wipedState('DISCONNECTED'),
      });
      await tx.oAuthAuthorizationRequest.deleteMany({ where: { workspaceId } });
      await tx.workspaceInvite.updateMany({
        where: { workspaceId, acceptedAt: null, revokedAt: null },
        data: { revokedAt: now, tokenSealed: null },
      });
      const queued = await tx.operation.updateMany({
        where: { workspaceId, status: 'QUEUED' },
        data: {
          status: 'CANCELLED',
          cancelRequested: true,
          finishedAt: now,
          heartbeatAt: null,
        },
      });
      await tx.operation.updateMany({
        where: { workspaceId, status: 'RUNNING' },
        data: { cancelRequested: true },
      });
      await tx.user.updateMany({
        where: { lastWorkspaceId: workspaceId },
        data: { lastWorkspaceId: null },
      });
      await this.audit.record(
        {
          action: 'workspace.deleted',
          workspaceId,
          target: { type: 'Workspace', id: workspaceId },
          metadata: {
            name: workspace.name,
            apiKeysRevoked: keys.count,
            credentialsDestroyed: credentials.count,
            oauthDisconnected: oauth.count,
            operationsCancelled: queued.count,
          },
        },
        tx,
      );
    });
  }

  /** Remembers the workspace for requests that send no X-Workspace-Id. */
  async activate(context: WorkspaceContext): Promise<void> {
    await this.prisma.user.update({
      where: { id: context.principal.userId },
      data: { lastWorkspaceId: context.workspaceId },
    });
  }
}
