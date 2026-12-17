import { Prisma } from '@specagentify/database';
import type { EnrichmentLayer } from '@specagentify/tool-engine';
import type { JobTx } from '../jobs/outbox.service';

/** Prisma value for the AI layer column: an empty layer is SQL NULL. */
export function layerColumn(
  layer: EnrichmentLayer | null,
): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return layer && Object.keys(layer).length > 0
    ? (layer as Prisma.InputJsonValue)
    : Prisma.DbNull;
}

/**
 * After a definition changed: pending suggestions were written for the old
 * one, and accepted ones in `dropped` are no longer on the tool.
 */
export async function markStale(
  tx: JobTx,
  workspaceId: string,
  toolId: string,
  dropped: readonly string[],
): Promise<void> {
  await tx.enrichmentProposal.updateMany({
    where: {
      workspaceId,
      toolId,
      OR: [{ status: 'PENDING' }, { status: 'ACCEPTED', field: { in: [...dropped] } }],
    },
    data: { status: 'STALE', decidedAt: new Date() },
  });
}

/** MCP registries rebuild when this moves; import previews don't expire. */
export async function bumpAgentConfig(
  tx: JobTx,
  workspaceId: string,
  projectId: string,
): Promise<void> {
  await tx.project.updateMany({
    where: { id: projectId, workspaceId },
    data: { policyVersion: { increment: 1 } },
  });
}
