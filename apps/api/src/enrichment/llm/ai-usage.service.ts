import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Operation, Prisma } from '@specagentify/database';
import type { AppEnv } from '../../config/env';
import { NonRetryableJobError } from '../../jobs/errors';
import { PrismaService } from '../../prisma/prisma.service';
import { effectiveSettings } from '../../workspaces/workspace-settings';
import type { LlmUsage } from './llm-client';
import {
  budgetedPromptTokens,
  costMicroUsd,
  type LlmSettings,
  llmSettings,
} from './llm-config';

/**
 * Who may use the AI provider and how much: the server's settings, the
 * workspace's opt-in, and one monthly token budget for everything AI does
 * (suggestions, S15; evaluations, S17).
 */
@Injectable()
export class AiUsage {
  readonly settings: LlmSettings | null;
  readonly monthlyBudget: number;

  constructor(
    private readonly prisma: PrismaService,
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
    return workspace !== null && effectiveSettings(workspace.settings).aiEnrichment;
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
        type: { in: ['SCHEMA_ENRICHMENT', 'EVAL_RUN'] },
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

  /** For jobs, before each call: opting out or running dry stops them. */
  async assertUsable(workspaceId: string): Promise<void> {
    if (!(await this.isAllowed(this.prisma, workspaceId))) {
      throw new NonRetryableJobError(
        'AI_NOT_ENABLED',
        'AI features were turned off for this workspace.',
      );
    }
    if (!(await this.hasBudget(this.prisma, workspaceId))) {
      throw new NonRetryableJobError(
        'AI_BUDGET_EXHAUSTED',
        'This month’s AI budget is used up. It resets on the first day of next month (UTC).',
      );
    }
  }

  /**
   * Adds to the operation right away, whatever comes of the answer. The
   * columns start as NULL, and NULL + n is NULL in SQL: hence COALESCE.
   */
  async record(
    operation: Pick<Operation, 'id' | 'workspaceId'>,
    model: string,
    usage: LlmUsage,
  ): Promise<void> {
    const cost = costMicroUsd(model, usage);
    const promptTokens = budgetedPromptTokens(usage);
    await this.prisma.$executeRaw`
      UPDATE "Operation" SET
        "promptTokens" = COALESCE("promptTokens", 0) + ${promptTokens}::int,
        "completionTokens" = COALESCE("completionTokens", 0) + ${usage.completionTokens}::int,
        "costMicroUsd" = CASE WHEN ${cost}::int IS NULL THEN "costMicroUsd"
          ELSE COALESCE("costMicroUsd", 0) + ${cost}::int END
      WHERE "id" = ${operation.id}::uuid
        AND "workspaceId" = ${operation.workspaceId}::uuid`;
  }
}
