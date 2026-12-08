import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { User } from '@specagentify/database';
import { type AuthUser, authUserSchema, slugify } from '@specagentify/shared';
import { AuditService } from '../audit/audit.service';
import type { Principal } from '../auth/principal';
import { isUniqueViolation } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';

export function toAuthUser(record: User): AuthUser {
  return authUserSchema.parse({
    id: record.id,
    email: record.email,
    displayName: record.displayName,
    avatarUrl: record.avatarUrl,
  });
}

export type Account = {
  user: User;
  personalWorkspaceId: string;
};

function personalWorkspaceName(user: AuthUser): string {
  const base = user.displayName?.trim() || user.email.split('@')[0] || 'My';
  return `${base.slice(0, 60)}'s workspace`;
}

function workspaceSlug(user: AuthUser): string {
  const base = slugify(user.email.split('@')[0] ?? 'workspace').slice(0, 30);
  return `${base}-${randomBytes(4).toString('hex')}`;
}

/**
 * Mirrors the Supabase user locally and makes sure they own exactly one
 * personal workspace. Idempotent and safe under concurrent first requests:
 * unique constraints (`User.id`, `Workspace.personalOwnerId`) decide races.
 */
@Injectable()
export class AccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async ensureAccount(user: AuthUser, principal: Principal): Promise<Account> {
    const record = await this.upsertUser(user, principal);
    const personalWorkspaceId = await this.ensurePersonalWorkspace(
      record,
      user,
      principal,
    );
    return {
      user: record.lastWorkspaceId
        ? record
        : { ...record, lastWorkspaceId: personalWorkspaceId },
      personalWorkspaceId,
    };
  }

  private async upsertUser(user: AuthUser, principal: Principal): Promise<User> {
    const profile = {
      email: user.email,
      displayName: user.displayName ?? null,
      avatarUrl: user.avatarUrl ?? null,
    };

    const existing = await this.prisma.user.findUnique({ where: { id: user.id } });
    if (existing) {
      const changed =
        existing.email !== profile.email ||
        existing.displayName !== profile.displayName ||
        existing.avatarUrl !== profile.avatarUrl;
      return changed
        ? this.prisma.user.update({ where: { id: user.id }, data: profile })
        : existing;
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.user.create({ data: { id: user.id, ...profile } });
        await this.audit.record(
          {
            principal,
            action: 'user.provisioned',
            target: { type: 'User', id: created.id },
          },
          tx,
        );
        return created;
      });
    } catch (error) {
      // A concurrent first request created the row first.
      if (isUniqueViolation(error)) {
        const raced = await this.prisma.user.findUnique({ where: { id: user.id } });
        if (raced) return raced;
      }
      throw error;
    }
  }

  private async ensurePersonalWorkspace(
    record: User,
    user: AuthUser,
    principal: Principal,
  ): Promise<string> {
    const existing = await this.prisma.workspace.findUnique({
      where: { personalOwnerId: record.id },
      select: { id: true },
    });
    if (existing) return existing.id;

    // Two attempts: the second covers the (astronomically rare) slug clash.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const workspace = await tx.workspace.create({
            data: {
              name: personalWorkspaceName(user),
              slug: workspaceSlug(user),
              personalOwnerId: record.id,
              members: { create: { userId: record.id, role: 'OWNER' } },
            },
            select: { id: true },
          });
          if (!record.lastWorkspaceId) {
            await tx.user.update({
              where: { id: record.id },
              data: { lastWorkspaceId: workspace.id },
            });
          }
          await this.audit.record(
            {
              principal,
              action: 'workspace.created',
              workspaceId: workspace.id,
              target: { type: 'Workspace', id: workspace.id },
              metadata: { personal: true },
            },
            tx,
          );
          return workspace.id;
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const raced = await this.prisma.workspace.findUnique({
          where: { personalOwnerId: record.id },
          select: { id: true },
        });
        if (raced) return raced.id;
      }
    }
    throw new Error('Could not provision a personal workspace');
  }
}
