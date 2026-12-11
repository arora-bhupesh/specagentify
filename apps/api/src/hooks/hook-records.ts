import type { Prisma } from '@specagentify/database';
import type { HookPhase } from '@specagentify/shared';
import type { PrismaService } from '../prisma/prisma.service';
import type { HookRecord } from './engine/engine';

/** What the engine needs from a `Hook` row. */
export const hookRecordSelect = {
  id: true,
  name: true,
  scope: true,
  phase: true,
  projectId: true,
  toolId: true,
  steps: true,
  appliesTo: true,
  priority: true,
  enabled: true,
  createdAt: true,
} satisfies Prisma.HookSelect;

/**
 * Enabled hooks that can apply to a project (and one tool, when given):
 * the workspace's, the project's, and the tool's own. Errors propagate, so
 * callers fail closed.
 */
export async function loadHooks(
  db: Pick<PrismaService, 'hook'>,
  workspaceId: string,
  projectId: string,
  options: { toolId?: string; phase?: HookPhase } = {},
): Promise<HookRecord[]> {
  return db.hook.findMany({
    where: {
      workspaceId,
      enabled: true,
      ...(options.phase ? { phase: options.phase } : {}),
      OR: [
        { scope: 'ACCOUNT' },
        { scope: 'PROJECT', projectId },
        {
          scope: 'TOOL',
          projectId,
          ...(options.toolId ? { toolId: options.toolId } : {}),
        },
      ],
    },
    select: hookRecordSelect,
  });
}
