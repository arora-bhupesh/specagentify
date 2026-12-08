import { Prisma } from '@specagentify/database';
import { DEV_AUTH_USER } from '@specagentify/shared';
import type { AuditService } from '../audit/audit.service';
import type { UserPrincipal } from '../auth/principal';
import type { PrismaService } from '../prisma/prisma.service';
import { AccountService } from './account.service';

const principal: UserPrincipal = {
  kind: 'user',
  userId: DEV_AUTH_USER.id,
  email: DEV_AUTH_USER.email,
  aal: null,
  amr: [],
  sessionId: null,
  isDevBypass: true,
};

const WS = '11111111-1111-4111-8111-111111111111';

const row = {
  id: DEV_AUTH_USER.id,
  email: DEV_AUTH_USER.email,
  displayName: DEV_AUTH_USER.displayName ?? null,
  avatarUrl: null,
  lastWorkspaceId: WS,
  createdAt: new Date(),
  updatedAt: new Date(),
};

function uniqueViolation(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
  });
}

function setup(options: { user: typeof row | null; workspace: { id: string } | null }) {
  const tx = {
    user: {
      create: jest.fn().mockResolvedValue({ ...row, lastWorkspaceId: null }),
      update: jest.fn().mockResolvedValue(row),
    },
    workspace: { create: jest.fn().mockResolvedValue({ id: WS }) },
  };
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue(options.user),
      update: jest.fn().mockResolvedValue(row),
    },
    workspace: { findUnique: jest.fn().mockResolvedValue(options.workspace) },
    $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new AccountService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
  );
  return { service, prisma, tx, audit };
}

describe('AccountService', () => {
  it('provisions user + personal workspace (owner) and audits both', async () => {
    const { service, tx, audit } = setup({ user: null, workspace: null });
    const account = await service.ensureAccount(DEV_AUTH_USER, principal);

    expect(account.personalWorkspaceId).toBe(WS);
    expect(account.user.lastWorkspaceId).toBe(WS);
    expect(tx.workspace.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          personalOwnerId: DEV_AUTH_USER.id,
          name: "Local Dev User's workspace",
          members: { create: { userId: DEV_AUTH_USER.id, role: 'OWNER' } },
        }),
      }),
    );
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: DEV_AUTH_USER.id },
      data: { lastWorkspaceId: WS },
    });
    expect(audit.record.mock.calls.map(([input]) => input.action)).toEqual([
      'user.provisioned',
      'workspace.created',
    ]);
  });

  it('does nothing for a known user with a workspace', async () => {
    const { service, prisma, audit } = setup({ user: row, workspace: { id: WS } });
    await service.ensureAccount(DEV_AUTH_USER, principal);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('updates profile fields that changed', async () => {
    const { service, prisma } = setup({
      user: { ...row, displayName: 'Old name' },
      workspace: { id: WS },
    });
    await service.ensureAccount(DEV_AUTH_USER, principal);
    expect(prisma.user.update).toHaveBeenCalled();
  });

  it('returns the winner when a concurrent request created the workspace first', async () => {
    const { service, prisma, tx } = setup({ user: row, workspace: null });
    tx.workspace.create.mockRejectedValueOnce(uniqueViolation());
    prisma.workspace.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'winner' });
    const account = await service.ensureAccount(DEV_AUTH_USER, principal);
    expect(account.personalWorkspaceId).toBe('winner');
    expect(tx.workspace.create).toHaveBeenCalledTimes(1);
  });

  it('returns the winner when a concurrent request created the user first', async () => {
    const { service, prisma, tx } = setup({ user: null, workspace: { id: WS } });
    tx.user.create.mockRejectedValueOnce(uniqueViolation());
    prisma.user.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(row);
    const account = await service.ensureAccount(DEV_AUTH_USER, principal);
    expect(account.user.id).toBe(row.id);
  });
});
