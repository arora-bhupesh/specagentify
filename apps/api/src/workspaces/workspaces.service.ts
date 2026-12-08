import { Injectable } from '@nestjs/common';
import type { Workspace, WorkspaceMember } from '@specagentify/database';
import {
  type AuthUser,
  permissionsFor,
  type Session,
  type UpdateWorkspaceInput,
  type WorkspaceView,
  workspaceSettingsSchema,
} from '@specagentify/shared';
import { AuditService } from '../audit/audit.service';
import type { Principal } from '../auth/principal';
import type { WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { PrismaService } from '../prisma/prisma.service';
import { AccountService, toAuthUser } from './account.service';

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
    settings: workspaceSettingsSchema.parse(workspace.settings ?? {}),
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
    };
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
    if (input.name !== undefined) changes.name = input.name;

    await this.prisma.$transaction(async (tx) => {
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
          metadata: { fields: Object.keys(changes) },
        },
        tx,
      );
    });
    return this.get(context);
  }

  /** Remembers the workspace for requests that send no X-Workspace-Id. */
  async activate(context: WorkspaceContext): Promise<void> {
    await this.prisma.user.update({
      where: { id: context.principal.userId },
      data: { lastWorkspaceId: context.workspaceId },
    });
  }
}
