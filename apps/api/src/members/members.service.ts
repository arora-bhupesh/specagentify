import { Injectable } from '@nestjs/common';
import type { Prisma, WorkspaceRole } from '@specagentify/database';
import {
  can,
  canInviteRole,
  type MemberList,
  type MemberRuleBlocker,
  type MemberView,
  permissionDeniedReason,
  removalBlocker,
  roleChangeBlocker,
} from '@specagentify/shared';
import { AuditService } from '../audit/audit.service';
import type { WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { PrismaService } from '../prisma/prisma.service';
import { freshRole, lockWorkspace, ownerCount } from './workspace-lock';

type Tx = Prisma.TransactionClient;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function memberNotFound(): AppException {
  return new AppException('NOT_FOUND', { message: 'Member not found' });
}

function personalWorkspace(): AppException {
  return new AppException('PERSONAL_WORKSPACE');
}

function blocked(blocker: MemberRuleBlocker): AppException {
  return blocker === 'LAST_OWNER'
    ? new AppException('LAST_OWNER')
    : new AppException('FORBIDDEN', {
        message: 'Only owners can change or remove owners, or make someone an owner',
      });
}

/** Why access is being taken away, recorded on each revocation. */
type RevokeReason = 'member_removed' | 'role_changed';

@Injectable()
export class MembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(context: WorkspaceContext): Promise<MemberList> {
    const rows = await this.prisma.workspaceMember.findMany({
      where: { workspaceId: context.workspaceId },
      include: { user: true },
      orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
    });
    return {
      items: rows.map((row): MemberView => ({
        userId: row.userId,
        email: row.user.email,
        displayName: row.user.displayName,
        avatarUrl: row.user.avatarUrl,
        role: row.role,
        joinedAt: row.createdAt.toISOString(),
        you: row.userId === context.principal.userId,
      })),
    };
  }

  async changeRole(
    context: WorkspaceContext,
    userId: string,
    next: WorkspaceRole,
  ): Promise<MemberView> {
    await this.prisma.$transaction(async (tx) => {
      const workspace = await lockWorkspace(tx, context.workspaceId);
      const actor = await freshRole(tx, context.workspaceId, context.principal.userId);
      if (!can(actor, 'members:manage')) {
        throw new AppException('FORBIDDEN', {
          message: permissionDeniedReason('members:manage'),
        });
      }
      const target = await this.targetRole(tx, context.workspaceId, userId);
      if (workspace.personal) throw personalWorkspace();
      if (target === next) return;
      const blocker = roleChangeBlocker({
        actor,
        target,
        next,
        ownerCount: await ownerCount(tx, context.workspaceId),
      });
      if (blocker) throw blocked(blocker);

      await tx.workspaceMember.update({
        where: { workspaceId_userId: { workspaceId: context.workspaceId, userId } },
        data: { role: next },
      });
      await this.audit.record(
        {
          action: 'member.role_changed',
          workspaceId: context.workspaceId,
          target: { type: 'user', id: userId },
          metadata: { before: target, after: next },
        },
        tx,
      );
      await this.revokeAccess(tx, context.workspaceId, userId, next, 'role_changed');
    });
    const member = (await this.list(context)).items.find((m) => m.userId === userId);
    if (!member) throw memberNotFound();
    return member;
  }

  /** Removes `userId`, or lets the caller leave when it is their own id. */
  async remove(context: WorkspaceContext, userId: string): Promise<void> {
    const self = userId === context.principal.userId;
    await this.prisma.$transaction(async (tx) => {
      const workspace = await lockWorkspace(tx, context.workspaceId);
      const actor = await freshRole(tx, context.workspaceId, context.principal.userId);
      if (!self && !can(actor, 'members:manage')) {
        throw new AppException('FORBIDDEN', {
          message: permissionDeniedReason('members:manage'),
        });
      }
      const target = await this.targetRole(tx, context.workspaceId, userId);
      if (workspace.personal) throw personalWorkspace();
      const blocker = removalBlocker({
        actor,
        target,
        self,
        ownerCount: await ownerCount(tx, context.workspaceId),
      });
      if (blocker) throw blocked(blocker);

      await tx.workspaceMember.delete({
        where: { workspaceId_userId: { workspaceId: context.workspaceId, userId } },
      });
      await tx.user.updateMany({
        where: { id: userId, lastWorkspaceId: context.workspaceId },
        data: { lastWorkspaceId: null },
      });
      await this.audit.record(
        {
          action: self ? 'member.left' : 'member.removed',
          workspaceId: context.workspaceId,
          target: { type: 'user', id: userId },
          metadata: { role: target },
        },
        tx,
      );
      await this.revokeAccess(tx, context.workspaceId, userId, null, 'member_removed');
    });
  }

  private async targetRole(
    tx: Tx,
    workspaceId: string,
    userId: string,
  ): Promise<WorkspaceRole> {
    if (!UUID.test(userId)) throw memberNotFound();
    const target = await tx.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
      select: { role: true },
    });
    if (!target) throw memberNotFound();
    return target.role;
  }

  /**
   * Takes away what the member's new role (null: removed) no longer allows:
   * their API keys when they can't own keys, and invites they could no
   * longer create. Otherwise a removed admin could have pre-invited an
   * address of their own and come back.
   */
  private async revokeAccess(
    tx: Tx,
    workspaceId: string,
    userId: string,
    role: WorkspaceRole | null,
    reason: RevokeReason,
  ): Promise<void> {
    const now = new Date();
    if (role === null) {
      // Their alerts name things in a workspace they can no longer see.
      await tx.notification.deleteMany({ where: { workspaceId, userId } });
    }
    if (role === null || !can(role, 'apikeys:manage:own')) {
      const keys = await tx.apiKey.findMany({
        where: { workspaceId, createdById: userId, revokedAt: null },
        select: { id: true, name: true, publicId: true },
      });
      if (keys.length > 0) {
        await tx.apiKey.updateMany({
          where: { workspaceId, id: { in: keys.map((k) => k.id) }, revokedAt: null },
          data: { revokedAt: now, version: { increment: 1 } },
        });
      }
      for (const key of keys) {
        await this.audit.record(
          {
            action: 'apikey.revoked',
            workspaceId,
            target: { type: 'api_key', id: key.id },
            metadata: { name: key.name, publicId: key.publicId, reason },
          },
          tx,
        );
      }

      // Apps they connected with OAuth (S19) lose access with the same rule.
      const grants = await tx.mcpGrant.findMany({
        where: { workspaceId, userId, revokedAt: null },
        select: { id: true, clientId: true, clientName: true },
      });
      if (grants.length > 0) {
        await tx.mcpGrant.updateMany({
          where: { workspaceId, id: { in: grants.map((g) => g.id) }, revokedAt: null },
          data: { revokedAt: now },
        });
      }
      for (const grant of grants) {
        await this.audit.record(
          {
            action: 'mcp_grant.revoked',
            workspaceId,
            target: { type: 'mcp_grant', id: grant.id },
            metadata: {
              client: grant.clientName,
              clientId: grant.clientId,
              userId,
              reason,
            },
          },
          tx,
        );
      }
    }

    const invites = await tx.workspaceInvite.findMany({
      where: { workspaceId, invitedById: userId, acceptedAt: null, revokedAt: null },
      select: { id: true, role: true },
    });
    const stale = invites.filter((i) => role === null || !canInviteRole(role, i.role));
    if (stale.length > 0) {
      await tx.workspaceInvite.updateMany({
        where: { workspaceId, id: { in: stale.map((i) => i.id) }, revokedAt: null },
        data: { revokedAt: now, tokenSealed: null },
      });
    }
    for (const invite of stale) {
      await this.audit.record(
        {
          action: 'invite.revoked',
          workspaceId,
          target: { type: 'invite', id: invite.id },
          metadata: {
            role: invite.role,
            reason: role === null ? 'inviter_removed' : 'inviter_role_changed',
          },
        },
        tx,
      );
    }
  }
}
