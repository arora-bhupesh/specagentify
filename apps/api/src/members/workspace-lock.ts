import type { Prisma, WorkspaceRole } from '@specagentify/database';
import { AppException } from '../common/errors/app-exception';

type Tx = Prisma.TransactionClient;

export type LockedWorkspace = { id: string; name: string; personal: boolean };

export function workspaceNotFound(): AppException {
  return new AppException('NOT_FOUND', { message: 'Workspace not found' });
}

/**
 * Locks the workspace row for the rest of `tx` (S18). Every membership
 * mutation, invite accept and workspace delete takes it first, so the rules
 * below run on rows nobody else can change until commit: two owners can't
 * demote each other to zero, and an actor removed meanwhile can't finish.
 */
export async function lockWorkspace(
  tx: Tx,
  workspaceId: string,
): Promise<LockedWorkspace> {
  const rows = await tx.$queryRaw<
    Array<{ name: string; personalOwnerId: string | null }>
  >`
    SELECT "name", "personalOwnerId" FROM "Workspace"
    WHERE "id" = ${workspaceId}::uuid AND "deletedAt" IS NULL
    FOR UPDATE`;
  const row = rows[0];
  if (!row) throw workspaceNotFound();
  return { id: workspaceId, name: row.name, personal: row.personalOwnerId !== null };
}

/** The caller's role read inside the lock; 404 when they are no longer a member. */
export async function freshRole(
  tx: Tx,
  workspaceId: string,
  userId: string,
): Promise<WorkspaceRole> {
  const membership = await tx.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { role: true },
  });
  if (!membership) throw workspaceNotFound();
  return membership.role;
}

export function ownerCount(tx: Tx, workspaceId: string): Promise<number> {
  return tx.workspaceMember.count({ where: { workspaceId, role: 'OWNER' } });
}
