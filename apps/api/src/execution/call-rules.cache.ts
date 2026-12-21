import { Injectable } from '@nestjs/common';
import type { HookRecord } from '../hooks/engine/engine';
import { loadHooks } from '../hooks/hook-records';
import { policyRecordSelect } from '../policies/policy-records';
import type { PolicyRecord } from '../policies/policy-resolver';
import { PrismaService } from '../prisma/prisma.service';

/** The enabled guardrails and hooks that can apply to one project's calls. */
export interface CallRules {
  guardrails: readonly PolicyRecord[];
  hooks: readonly HookRecord[];
}

const MAX_PROJECTS = 1_000;

/** Rows scoped to one tool reach only that tool's calls. */
function forTool<T extends { scope: string; toolId: string | null }>(
  rows: readonly T[],
  toolId: string,
): T[] {
  return rows.filter((row) => row.scope !== 'TOOL' || row.toolId === toolId);
}

/**
 * Guardrails and hooks per project, keyed by `Project.policyVersion`: every
 * policy and hook write bumps it in the same transaction (for a workspace-wide
 * row, on every project of the workspace). Callers pass the version they read
 * in the same request, so a committed change applies from the next call, as
 * it did when every call queried the rows. Rows are cached, never decisions:
 * guardrails and hooks are still evaluated per call against the tool as it is.
 *
 * Like `ToolRegistryCache`, an entry is tagged with the version read BEFORE
 * loading, so a concurrent write can only make it look stale, never fresh.
 * In memory, LRU, one build per project at a time. Load errors propagate
 * (callers fail closed) and are not cached.
 */
@Injectable()
export class CallRulesCache {
  private readonly entries = new Map<string, { version: number; rules: CallRules }>();
  private readonly building = new Map<
    string,
    { version: number; promise: Promise<CallRules> }
  >();

  constructor(private readonly prisma: PrismaService) {}

  /** The rules that can apply to one tool's calls. */
  async forTool(
    workspaceId: string,
    projectId: string,
    policyVersion: number,
    toolId: string,
  ): Promise<CallRules> {
    const rules = await this.get(workspaceId, projectId, policyVersion);
    return {
      guardrails: forTool(rules.guardrails, toolId),
      hooks: forTool(rules.hooks, toolId),
    };
  }

  private async get(
    workspaceId: string,
    projectId: string,
    version: number,
  ): Promise<CallRules> {
    const cached = this.entries.get(projectId);
    if (cached && cached.version >= version) {
      this.entries.delete(projectId);
      this.entries.set(projectId, cached);
      return cached.rules;
    }
    const pending = this.building.get(projectId);
    if (pending && pending.version >= version) return pending.promise;

    const promise = this.load(workspaceId, projectId).then((rules) => {
      const current = this.entries.get(projectId);
      if (!current || current.version < version) {
        this.entries.delete(projectId);
        this.entries.set(projectId, { version, rules });
        while (this.entries.size > MAX_PROJECTS) {
          this.entries.delete(this.entries.keys().next().value!);
        }
      }
      return rules;
    });
    const entry = { version, promise };
    this.building.set(projectId, entry);
    void promise
      .finally(() => {
        if (this.building.get(projectId) === entry) this.building.delete(projectId);
      })
      .catch(() => undefined);
    return promise;
  }

  private async load(workspaceId: string, projectId: string): Promise<CallRules> {
    const [guardrails, hooks] = await Promise.all([
      this.prisma.policy.findMany({
        where: {
          workspaceId,
          kind: 'GUARDRAIL',
          enabled: true,
          OR: [
            { scope: 'ACCOUNT' },
            { scope: 'PROJECT', projectId },
            { scope: 'TOOL', projectId },
          ],
        },
        select: policyRecordSelect,
      }),
      loadHooks(this.prisma, workspaceId, projectId),
    ]);
    return { guardrails, hooks };
  }
}
