import { DEV_AUTH_USER } from '@specagentify/shared';
import { AuthService } from './auth.service';
import type { PrismaService } from '../prisma/prisma.service';

describe('AuthService', () => {
  it('upserts and maps user', async () => {
    const prisma = {
      user: {
        upsert: jest.fn().mockResolvedValue({
          id: DEV_AUTH_USER.id,
          email: DEV_AUTH_USER.email,
          displayName: DEV_AUTH_USER.displayName,
          avatarUrl: null,
        }),
      },
    } as unknown as PrismaService;

    const service = new AuthService(prisma);
    const result = await service.getOrCreateUser(DEV_AUTH_USER);
    expect(result.email).toBe(DEV_AUTH_USER.email);
    expect(prisma.user.upsert).toHaveBeenCalled();
  });
});
