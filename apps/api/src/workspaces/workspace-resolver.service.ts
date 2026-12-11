import { Injectable } from '@nestjs/common';
import { type AuthUser, workspaceSettingsSchema } from '@specagentify/shared';
import type { UserPrincipal } from '../auth/principal';
import type { WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { PrismaService } from '../prisma/prisma.service';
import { AccountService } from './account.service';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function workspaceNotFound(): AppException {
  // Same response for "doesn't exist" and "not a member": no existence leak.
  return new AppException('NOT_FOUND', {
    message: 'Workspace not found',
    hint: 'Switch to a workspace you are a member of.',
  });
}

/** Fails closed: settings that don't parse are treated as requiring MFA. */
export function requiresMfa(settings: unknown): boolean {
  const parsed = workspaceSettingsSchema.safeParse(settings ?? {});
  return parsed.success ? parsed.data.requireMfa : true;
}

/**
 * Turns "which workspace is this request for?" into a validated membership.
 * Requested id (header or route param) must be a workspace the user belongs
 * to; otherwise 404. Without one, falls back to the last used workspace, then
 * the personal workspace (provisioned on demand).
 */
@Injectable()
export class WorkspaceResolver {
  constructor(
    private readonly prisma: PrismaService,
    private readonly account: AccountService,
  ) {}

  async resolve(
    principal: UserPrincipal,
    user: AuthUser,
    requestedId: string | undefined,
  ): Promise<WorkspaceContext> {
    if (requestedId !== undefined) {
      if (!UUID_PATTERN.test(requestedId)) throw workspaceNotFound();
      const context = await this.membership(principal, requestedId);
      if (!context) throw workspaceNotFound();
      return context;
    }

    const stored = await this.prisma.user.findUnique({
      where: { id: principal.userId },
      select: { lastWorkspaceId: true },
    });
    if (stored?.lastWorkspaceId) {
      const context = await this.membership(principal, stored.lastWorkspaceId);
      if (context) return context;
    }

    const { personalWorkspaceId } = await this.account.ensureAccount(user, principal);
    const context = await this.membership(principal, personalWorkspaceId);
    if (!context) throw workspaceNotFound();
    return context;
  }

  private async membership(
    principal: UserPrincipal,
    workspaceId: string,
  ): Promise<WorkspaceContext | null> {
    const membership = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: principal.userId } },
      select: {
        role: true,
        workspace: { select: { deletedAt: true, settings: true } },
      },
    });
    if (!membership || membership.workspace.deletedAt) return null;
    return {
      workspaceId,
      role: membership.role,
      principal,
      requireMfa: requiresMfa(membership.workspace.settings),
    };
  }
}
