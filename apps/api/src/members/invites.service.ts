import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma, WorkspaceInvite } from '@specagentify/database';
import {
  type AuthUser,
  type CreateInviteInput,
  INVITES_PER_INVITER_PER_DAY,
  INVITE_TTL_DAYS,
  type InviteAccepted,
  type InviteCreated,
  type InviteList,
  type InviteLookup,
  type InviteView,
  MAX_PENDING_INVITES,
  canInviteRole,
  maskEmail,
  normalizeEmail,
} from '@specagentify/shared';
import { randomUUID } from 'node:crypto';
import type { UserPrincipal } from '../auth/principal';
import { AuditService } from '../audit/audit.service';
import type { WorkspaceContext } from '../authz/workspace-context';
import { SecretBoxService } from '../common/crypto/secret-box.service';
import { AppException } from '../common/errors/app-exception';
import { isUniqueViolation } from '../common/prisma-errors';
import type { AppEnv } from '../config/env';
import { OutboxService } from '../jobs/outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { AccountService } from '../workspaces/account.service';
import { EMAIL_SENDER, type EmailSender } from './email-sender';
import { inviteEmailJob } from './invite-email.job';
import {
  hashInviteToken,
  inviteTokenAad,
  inviteUrl,
  newInviteToken,
} from './invite-token';
import { publicWebUrl } from './web-url';
import { freshRole, lockWorkspace } from './workspace-lock';

type Tx = Prisma.TransactionClient;

const DAY_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function inviteInvalid(): AppException {
  return new AppException('INVITE_INVALID');
}

function isPending(
  invite: Pick<WorkspaceInvite, 'acceptedAt' | 'revokedAt' | 'expiresAt'>,
) {
  return !invite.acceptedAt && !invite.revokedAt && invite.expiresAt > new Date();
}

@Injectable()
export class InvitesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly box: SecretBoxService,
    private readonly account: AccountService,
    private readonly config: ConfigService<AppEnv, true>,
    @Inject(EMAIL_SENDER) private readonly sender: EmailSender | null,
  ) {}

  async list(context: WorkspaceContext): Promise<InviteList> {
    const rows = await this.prisma.workspaceInvite.findMany({
      where: {
        workspaceId: context.workspaceId,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
    return { items: await this.views(rows) };
  }

  async create(
    context: WorkspaceContext,
    input: CreateInviteInput,
  ): Promise<InviteCreated> {
    const email = input.email.trim();
    const emailNormalized = normalizeEmail(email);
    const token = newInviteToken();
    const id = randomUUID();
    const sealToken = this.sender?.provider === 'resend';

    const row = await this.prisma
      .$transaction(async (tx) => {
        const workspace = await lockWorkspace(tx, context.workspaceId);
        if (workspace.personal) throw new AppException('PERSONAL_WORKSPACE');
        const actor = await freshRole(
          tx,
          context.workspaceId,
          context.principal.userId,
        );
        if (!canInviteRole(actor, input.role)) {
          throw new AppException('FORBIDDEN', {
            message:
              input.role === 'OWNER'
                ? 'Only owners can invite owners'
                : 'Only owners and admins can invite people',
          });
        }
        await this.assertNotMember(tx, context.workspaceId, emailNormalized);
        await this.assertWithinLimits(tx, context, emailNormalized);
        await this.replaceOpenInvite(tx, context.workspaceId, emailNormalized);

        const created = await tx.workspaceInvite.create({
          data: {
            id,
            workspaceId: context.workspaceId,
            email,
            emailNormalized,
            role: input.role,
            tokenHash: hashInviteToken(token),
            tokenSealed: sealToken ? this.box.seal(token, inviteTokenAad(id)) : null,
            invitedById: context.principal.userId,
            expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * DAY_MS),
          },
        });
        await this.audit.record(
          {
            action: 'invite.created',
            workspaceId: context.workspaceId,
            target: { type: 'invite', id },
            metadata: { email, role: input.role },
          },
          tx,
        );
        if (this.sender) {
          await this.outbox.enqueue(
            tx,
            inviteEmailJob,
            { inviteId: id },
            {
              workspaceId: context.workspaceId,
              createdById: context.principal.userId,
              summary: 'Invite email',
            },
          );
        }
        return created;
      })
      .catch((error: unknown) => {
        // Two concurrent invites to one address: the partial unique index wins.
        if (isUniqueViolation(error)) {
          throw new AppException('CONFLICT', {
            message: 'An invite to this address was just created',
            hint: 'Refresh the list of pending invites.',
          });
        }
        throw error;
      });

    const [invite] = await this.views([row]);
    return {
      invite: invite!,
      inviteUrl: inviteUrl(publicWebUrl(this.config), token),
      emailed: this.sender?.provider === 'resend',
    };
  }

  async revoke(context: WorkspaceContext, inviteId: string): Promise<void> {
    if (!UUID.test(inviteId))
      throw new AppException('NOT_FOUND', { message: 'Invite not found' });
    await this.prisma.$transaction(async (tx) => {
      const invite = await tx.workspaceInvite.findFirst({
        where: {
          id: inviteId,
          workspaceId: context.workspaceId,
          acceptedAt: null,
          revokedAt: null,
        },
        select: { id: true, role: true, email: true },
      });
      if (!invite) throw new AppException('NOT_FOUND', { message: 'Invite not found' });
      await tx.workspaceInvite.updateMany({
        where: { id: invite.id, workspaceId: context.workspaceId, revokedAt: null },
        data: { revokedAt: new Date(), tokenSealed: null },
      });
      await this.audit.record(
        {
          action: 'invite.revoked',
          workspaceId: context.workspaceId,
          target: { type: 'invite', id: invite.id },
          metadata: { email: invite.email, role: invite.role },
        },
        tx,
      );
    });
  }

  async lookup(principal: UserPrincipal, token: string): Promise<InviteLookup> {
    const invite = await this.findByToken(this.prisma, token);
    if (!invite || !isPending(invite) || invite.workspace.deletedAt)
      throw inviteInvalid();
    const inviter = await this.prisma.user.findUnique({
      where: { id: invite.invitedById },
      select: { email: true, displayName: true },
    });
    return {
      workspaceName: invite.workspace.name,
      role: invite.role,
      invitedBy: inviter ? (inviter.displayName ?? inviter.email) : null,
      emailMasked: maskEmail(invite.email),
      emailMatches: normalizeEmail(principal.email) === invite.emailNormalized,
      expiresAt: invite.expiresAt.toISOString(),
    };
  }

  async accept(
    principal: UserPrincipal,
    user: AuthUser,
    token: string,
  ): Promise<InviteAccepted> {
    // A brand-new user may accept before anything else provisioned them.
    await this.account.ensureAccount(user, principal);
    return this.prisma.$transaction(async (tx) => {
      const found = await this.findByToken(tx, token);
      if (!found) throw inviteInvalid();
      try {
        await lockWorkspace(tx, found.workspaceId);
      } catch {
        throw inviteInvalid();
      }
      // Re-read under the lock: a concurrent accept or revoke may have won.
      const invite = await this.findByToken(tx, token);
      if (!invite || !isPending(invite)) throw inviteInvalid();
      if (normalizeEmail(principal.email) !== invite.emailNormalized) {
        throw new AppException('INVITE_EMAIL_MISMATCH', {
          message: `This invite is for ${maskEmail(invite.email)}`,
        });
      }

      const { count } = await tx.workspaceInvite.updateMany({
        where: {
          id: invite.id,
          workspaceId: invite.workspaceId,
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        data: { acceptedAt: new Date(), tokenSealed: null },
      });
      if (count === 0) throw inviteInvalid();

      const existing = await tx.workspaceMember.findUnique({
        where: {
          workspaceId_userId: {
            workspaceId: invite.workspaceId,
            userId: principal.userId,
          },
        },
        select: { role: true },
      });
      // A stale invite never changes the role of someone who is already in.
      if (!existing) {
        await tx.workspaceMember.create({
          data: {
            workspaceId: invite.workspaceId,
            userId: principal.userId,
            role: invite.role,
          },
        });
        await this.audit.record(
          {
            action: 'member.added',
            workspaceId: invite.workspaceId,
            target: { type: 'user', id: principal.userId },
            metadata: { role: invite.role, inviteId: invite.id },
          },
          tx,
        );
      }
      await this.audit.record(
        {
          action: 'invite.accepted',
          workspaceId: invite.workspaceId,
          target: { type: 'invite', id: invite.id },
          metadata: { role: invite.role, alreadyMember: existing !== null },
        },
        tx,
      );
      return { workspaceId: invite.workspaceId };
    });
  }

  /**
   * The token is the only key here, so the workspace isn't known yet: one
   * raw select by hash (the tenant guard rejects unscoped model queries),
   * then a scoped read.
   */
  private async findByToken(db: Tx | PrismaService, token: string) {
    const rows = await db.$queryRaw<Array<{ id: string; workspaceId: string }>>`
      SELECT "id", "workspaceId" FROM "WorkspaceInvite"
      WHERE "tokenHash" = ${hashInviteToken(token)}`;
    const ref = rows[0];
    if (!ref) return null;
    return db.workspaceInvite.findFirst({
      where: { id: ref.id, workspaceId: ref.workspaceId },
      include: { workspace: { select: { name: true, deletedAt: true } } },
    });
  }

  private async assertNotMember(
    tx: Tx,
    workspaceId: string,
    email: string,
  ): Promise<void> {
    const member = await tx.workspaceMember.findFirst({
      where: { workspaceId, user: { email: { equals: email, mode: 'insensitive' } } },
      select: { userId: true },
    });
    if (member) throw new AppException('ALREADY_MEMBER');
  }

  private async assertWithinLimits(
    tx: Tx,
    context: WorkspaceContext,
    email: string,
  ): Promise<void> {
    const pending = await tx.workspaceInvite.count({
      where: {
        workspaceId: context.workspaceId,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: new Date() },
        emailNormalized: { not: email },
      },
    });
    if (pending >= MAX_PENDING_INVITES) {
      throw new AppException('LIMIT_REACHED', {
        message: `A workspace can have at most ${MAX_PENDING_INVITES} pending invites`,
        hint: 'Revoke invites that are no longer needed.',
      });
    }
    // Across workspaces, so raw SQL (the tenant guard scopes model queries).
    const since = new Date(Date.now() - DAY_MS);
    const [sent] = await tx.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*) AS "count" FROM "WorkspaceInvite"
      WHERE "invitedById" = ${context.principal.userId}::uuid AND "createdAt" > ${since}`;
    if (Number(sent?.count ?? 0) >= INVITES_PER_INVITER_PER_DAY) {
      throw new AppException('LIMIT_REACHED', {
        message: `You can send at most ${INVITES_PER_INVITER_PER_DAY} invites a day`,
        hint: 'Try again tomorrow.',
      });
    }
  }

  /** Re-inviting an address revokes its open invite (expired included). */
  private async replaceOpenInvite(
    tx: Tx,
    workspaceId: string,
    email: string,
  ): Promise<void> {
    const open = await tx.workspaceInvite.findMany({
      where: { workspaceId, emailNormalized: email, acceptedAt: null, revokedAt: null },
      select: { id: true, role: true },
    });
    if (open.length === 0) return;
    await tx.workspaceInvite.updateMany({
      where: { workspaceId, id: { in: open.map((i) => i.id) }, revokedAt: null },
      data: { revokedAt: new Date(), tokenSealed: null },
    });
    for (const invite of open) {
      await this.audit.record(
        {
          action: 'invite.revoked',
          workspaceId,
          target: { type: 'invite', id: invite.id },
          metadata: { role: invite.role, reason: 'replaced' },
        },
        tx,
      );
    }
  }

  private async views(rows: WorkspaceInvite[]): Promise<InviteView[]> {
    const inviterIds = [...new Set(rows.map((r) => r.invitedById))];
    const inviters = await this.prisma.user.findMany({
      where: { id: { in: inviterIds } },
      select: { id: true, email: true },
    });
    const emails = new Map(inviters.map((u) => [u.id, u.email]));
    return rows.map((row) => ({
      id: row.id,
      email: row.email,
      role: row.role,
      invitedById: row.invitedById,
      invitedByEmail: emails.get(row.invitedById) ?? null,
      expiresAt: row.expiresAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
    }));
  }
}
