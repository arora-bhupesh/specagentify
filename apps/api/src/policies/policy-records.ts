import type { Prisma } from '@specagentify/database';
import { storedGuardrailSchema } from '@specagentify/shared';
import type { PrismaService } from '../prisma/prisma.service';
import type { PolicyRecord } from './policy-resolver';

export const policyRecordSelect = {
  id: true,
  scope: true,
  kind: true,
  projectId: true,
  toolId: true,
  name: true,
  content: true,
  appliesTo: true,
  guardrail: true,
  priority: true,
  enabled: true,
  createdAt: true,
} as const;

/** Enabled guidance that can reach this project's agents (workspace + project + its tools). */
export function loadGuidance(
  prisma: PrismaService,
  workspaceId: string,
  projectId: string,
  toolId?: string,
): Promise<PolicyRecord[]> {
  return prisma.policy.findMany({
    where: {
      workspaceId,
      kind: 'GUIDANCE',
      enabled: true,
      OR: [
        { scope: 'ACCOUNT' },
        { scope: 'PROJECT', projectId },
        toolId ? { scope: 'TOOL', projectId, toolId } : { scope: 'TOOL', projectId },
      ],
    },
    select: policyRecordSelect,
  });
}

type Tx = Prisma.TransactionClient;

async function guardrailRows(tx: Tx, workspaceId: string) {
  const rows = await tx.policy.findMany({
    where: { workspaceId, kind: 'GUARDRAIL' },
    select: { id: true, guardrail: true },
  });
  return rows.flatMap((row) => {
    const parsed = storedGuardrailSchema.safeParse(row.guardrail);
    return parsed.success ? [{ id: row.id, rule: parsed.data }] : [];
  });
}

/**
 * Key rotation (S13): guardrails aimed at the old key also target its
 * successor, so rotating never escapes them. Bumps each policy's version so
 * an editor holding the old one gets a conflict instead of dropping the id,
 * and, like every policy write, the workspace's `Project.policyVersion`, so
 * cached guardrails (`CallRulesCache`) pick up the new target at once.
 */
export async function carryGuardrailTargets(
  tx: Tx,
  workspaceId: string,
  fromKeyId: string,
  toKeyId: string,
): Promise<void> {
  let changed = false;
  for (const { id, rule } of await guardrailRows(tx, workspaceId)) {
    if (!rule.apiKeyIds?.includes(fromKeyId) || rule.apiKeyIds.includes(toKeyId))
      continue;
    changed = true;
    await tx.policy.updateMany({
      where: { id, workspaceId },
      data: {
        guardrail: {
          ...rule,
          apiKeyIds: [...rule.apiKeyIds, toKeyId],
        } as Prisma.InputJsonValue,
        version: { increment: 1 },
      },
    });
  }
  if (changed) {
    await tx.project.updateMany({
      where: { workspaceId },
      data: { policyVersion: { increment: 1 } },
    });
  }
}

/** Guardrails limited to a toolset (deleting it would silently drop them). */
export async function guardrailsTargetingToolset(
  tx: Tx,
  workspaceId: string,
  toolsetId: string,
): Promise<number> {
  return (await guardrailRows(tx, workspaceId)).filter((g) =>
    g.rule.toolsetIds?.includes(toolsetId),
  ).length;
}
