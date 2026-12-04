import { Injectable } from '@nestjs/common';
import { type AuthUser, authUserSchema } from '@specagentify/shared';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class AuthService {
  constructor(private readonly prisma: PrismaService) {}

  async getOrCreateUser(user: AuthUser): Promise<AuthUser> {
    const record = await this.prisma.user.upsert({
      where: { id: user.id },
      create: {
        id: user.id,
        email: user.email,
        displayName: user.displayName ?? null,
        avatarUrl: user.avatarUrl ?? null,
      },
      update: {
        email: user.email,
        displayName: user.displayName ?? null,
        avatarUrl: user.avatarUrl ?? null,
      },
    });

    return authUserSchema.parse({
      id: record.id,
      email: record.email,
      displayName: record.displayName,
      avatarUrl: record.avatarUrl,
    });
  }
}
