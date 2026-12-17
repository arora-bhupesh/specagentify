import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Operation, Prisma } from '@specagentify/database';
import { MAX_ENRICHMENT_TOOLS } from '@specagentify/shared';
import type { AppEnv } from '../config/env';
import { type JobTx, OutboxService } from '../jobs/outbox.service';
import { aiAllowed } from '../workspaces/workspace-settings';
import { enrichToolsJob } from './enrichment-jobs';
import { type LlmSettings, llmSettings } from './llm/llm-config';
import { PROMPT_VERSION } from './prompt';

/** `Tool.enrichedWith` values that mean "this model has nothing left to do". */
export function doneMarks(settings: LlmSettings, quality: boolean): string[] {
  const marks = [mark(settings.qualityModel)];
  return quality ? marks : [mark(settings.fastModel), ...marks];
}

export function mark(model: string): string {
  return `${PROMPT_VERSION}|${model}`.slice(0, 120);
}

/** Never sent to the model: disabled, removed or suspicious tools. */
export const enrichableWhere = {
  enabled: true,
  reviewRequired: false,
  removedFromSpecAt: null,
} satisfies Prisma.ToolWhereInput;

export function notDoneWhere(marks: string[]): Prisma.ToolWhereInput {
  return { OR: [{ enrichedWith: null }, { enrichedWith: { notIn: marks } }] };
}

/**
 * Starting AI runs and what limits them: provider, workspace opt-in, budget.
 * Used by the API, the import (worker) and the job itself.
 */
@Injectable()
export class EnrichmentStarter {
  readonly settings: LlmSettings | null;
  readonly monthlyBudget: number;

  constructor(
    private readonly outbox: OutboxService,
    config: ConfigService<AppEnv, true>,
  ) {
    this.settings = llmSettings(config);
    this.monthlyBudget = config.get('LLM_MONTHLY_TOKEN_BUDGET', { infer: true });
  }

  async isAllowed(
    client: Prisma.TransactionClient,
    workspaceId: string,
  ): Promise<boolean> {
    const workspace = await client.workspace.findFirst({
      where: { id: workspaceId, deletedAt: null },
      select: { settings: true },
    });
    return workspace !== null && aiAllowed(workspace.settings);
  }

  /** Tokens this workspace used in the current UTC month. */
  async usedTokens(
    client: Prisma.TransactionClient,
    workspaceId: string,
    now = new Date(),
  ): Promise<number> {
    const { _sum } = await client.operation.aggregate({
      where: {
        workspaceId,
        type: 'SCHEMA_ENRICHMENT',
        queuedAt: {
          gte: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
        },
      },
      _sum: { promptTokens: true, completionTokens: true },
    });
    return (_sum.promptTokens ?? 0) + (_sum.completionTokens ?? 0);
  }

  async hasBudget(
    client: Prisma.TransactionClient,
    workspaceId: string,
  ): Promise<boolean> {
    return (await this.usedTokens(client, workspaceId)) < this.monthlyBudget;
  }

  enqueue(
    tx: JobTx,
    run: {
      workspaceId: string;
      projectId: string;
      createdById: string | null;
      parentId?: string;
      toolIds: string[];
      quality: boolean;
    },
  ): Promise<Operation> {
    const { toolIds, quality, ...scope } = run;
    const count = `${toolIds.length} tool${toolIds.length === 1 ? '' : 's'}`;
    return this.outbox.enqueue(
      tx,
      enrichToolsJob,
      { toolIds, quality },
      { ...scope, summary: `AI suggestions for ${count}` },
    );
  }

  /**
   * After an import, in its transaction: suggestions for the tools it added or
   * changed. Does nothing unless AI is configured, allowed and within budget.
   */
  async afterImport(
    tx: JobTx,
    run: {
      workspaceId: string;
      projectId: string;
      createdById: string | null;
      toolIds: string[];
    },
  ): Promise<void> {
    if (!this.settings || run.toolIds.length === 0) return;
    if (!(await this.isAllowed(tx, run.workspaceId))) return;
    if (!(await this.hasBudget(tx, run.workspaceId))) return;
    const tools = await tx.tool.findMany({
      where: {
        workspaceId: run.workspaceId,
        projectId: run.projectId,
        id: { in: run.toolIds },
        ...enrichableWhere,
      },
      select: { id: true },
      orderBy: { canonicalName: 'asc' },
      take: MAX_ENRICHMENT_TOOLS,
    });
    if (tools.length === 0) return;
    await this.enqueue(tx, {
      ...run,
      toolIds: tools.map((tool) => tool.id),
      quality: false,
    });
  }
}
