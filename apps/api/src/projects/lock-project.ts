import type { Prisma } from '@specagentify/database';

/**
 * Locks the project's row for this transaction and returns it, or null when it
 * is gone or in the trash. Everything that writes a project's tools takes this
 * lock BEFORE reading or writing them (an import does too), so writers queue up
 * instead of deadlocking and never overwrite each other's layers.
 *
 * `NO KEY`: inserts that only reference the project aren't blocked.
 */
export async function lockProject(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  projectId: string,
): Promise<{ slug: string; name: string; settings: unknown } | null> {
  const rows = await tx.$queryRaw<
    Array<{ slug: string; name: string; settings: unknown }>
  >`
    SELECT "slug", "name", "settings" FROM "Project"
    WHERE "id" = ${projectId}::uuid AND "workspaceId" = ${workspaceId}::uuid
      AND "deletedAt" IS NULL
    FOR NO KEY UPDATE`;
  return rows[0] ?? null;
}
