import { DEV_AUTH_USER } from '@specagentify/shared';
import type { AuditService } from '../audit/audit.service';
import type { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';
import type { UserPrincipal } from './principal';

const principal: UserPrincipal = {
  kind: 'user',
  userId: DEV_AUTH_USER.id,
  email: DEV_AUTH_USER.email,
  aal: null,
  amr: [],
  sessionId: null,
  isDevBypass: true,
};

const row = {
  id: DEV_AUTH_USER.id,
  email: DEV_AUTH_USER.email,
  displayName: DEV_AUTH_USER.displayName,
  avatarUrl: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

function setup(existing: typeof row | null) {
  const tx = { user: { create: jest.fn().mockResolvedValue(row) } };
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue(existing),
      update: jest.fn().mockResolvedValue(row),
    },
    $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new AuthService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
  );
  return { service, prisma, tx, audit };
}

describe('AuthService', () => {
  it('creates the user and audits user.provisioned in the same transaction', async () => {
    const { service, tx, audit } = setup(null);
    const result = await service.getOrCreateUser(DEV_AUTH_USER, principal);
    expect(result.email).toBe(DEV_AUTH_USER.email);
    expect(tx.user.create).toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'user.provisioned',
        target: { type: 'User', id: row.id },
      }),
      tx,
    );
  });

  it('returns an unchanged existing user without writing', async () => {
    const { service, prisma, audit } = setup(row);
    await service.getOrCreateUser(DEV_AUTH_USER, principal);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('updates profile fields that changed', async () => {
    const { service, prisma } = setup({ ...row, displayName: 'Old name' });
    await service.getOrCreateUser(DEV_AUTH_USER, principal);
    expect(prisma.user.update).toHaveBeenCalled();
  });
});
