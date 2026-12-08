import { Injectable } from '@nestjs/common';
import type { User } from '@specagentify/database';
import { type AuthUser, authUserSchema } from '@specagentify/shared';
import { AuditService } from '../audit/audit.service';
import { isUniqueViolation } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import type { Principal } from './principal';

function toAuthUser(record: User): AuthUser {
  return authUserSchema.parse({
    id: record.id,
    email: record.email,
    displayName: record.displayName,
    avatarUrl: record.avatarUrl,
  });
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Mirrors the Supabase user locally; audits the first sign-in. */
  async getOrCreateUser(user: AuthUser, principal: Principal): Promise<AuthUser> {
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
      return toAuthUser(
        changed
          ? await this.prisma.user.update({ where: { id: user.id }, data: profile })
          : existing,
      );
    }

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const record = await tx.user.create({ data: { id: user.id, ...profile } });
        await this.audit.record(
          {
            principal,
            action: 'user.provisioned',
            target: { type: 'User', id: record.id },
          },
          tx,
        );
        return record;
      });
      return toAuthUser(created);
    } catch (error) {
      // A concurrent first request created the row first.
      if (isUniqueViolation(error)) {
        const raced = await this.prisma.user.findUnique({ where: { id: user.id } });
        if (raced) return toAuthUser(raced);
      }
      throw error;
    }
  }
}
