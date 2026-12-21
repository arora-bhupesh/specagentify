import { Inject, Injectable } from '@nestjs/common';
import { MAX_EVAL_SUITES } from '@specagentify/shared';
import type { z } from 'zod';
import { AiUsage } from '../enrichment/llm/ai-usage.service';
import {
  LLM_CLIENT,
  type LlmClient,
  LlmOutputError,
} from '../enrichment/llm/llm-client';
import { NonRetryableJobError, RetryableJobError } from '../jobs/errors';
import { JobHandler, type JobContext } from '../jobs/job-handler.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { lockProject } from '../projects/lock-project';
import { evalTasksJob } from './eval-jobs';
import { EvalTools } from './eval-tools.service';
import {
  STARTER_JSON_SCHEMA,
  STARTER_PROMPT,
  starterOutputSchema,
  starterUserPrompt,
  toStarterTasks,
} from './starter-tasks';

/** Writes a first suite for people to correct and extend (S17). */
@Injectable()
@JobHandler(evalTasksJob)
export class StarterTasksHandler {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiUsage,
    private readonly tools: EvalTools,
    @Inject(LLM_CLIENT) private readonly llm: LlmClient | null,
  ) {}

  async run(
    ctx: JobContext<z.output<typeof evalTasksJob.input>>,
  ): Promise<{ tasks: number }> {
    const { workspaceId, projectId, createdById } = ctx.operation;
    const { settings } = this.ai;
    if (!settings || !this.llm) {
      throw new NonRetryableJobError(
        'AI_NOT_CONFIGURED',
        'This server has no AI provider.',
      );
    }
    if (!projectId) throw projectGone();
    await ctx.throwIfCancelled();
    await this.ai.assertUsable(workspaceId);
    const { tools } = await this.tools.load(workspaceId, projectId, null);
    const tasks = await this.write(ctx, this.llm, settings.qualityModel, tools);
    if (tasks.length === 0) {
      throw new NonRetryableJobError(
        'LLM_NO_VALID_OUTPUT',
        'The AI model wrote no usable tasks. Try again, or write the first ones yourself.',
      );
    }
    await ctx.once('suite', async (tx) => {
      // The same lock and limit as a suite made by hand.
      if (!(await lockProject(tx, workspaceId, projectId))) throw projectGone();
      const count = await tx.evalSuite.count({ where: { workspaceId, projectId } });
      if (count >= MAX_EVAL_SUITES) {
        throw new NonRetryableJobError(
          'EVAL_SUITE_LIMIT',
          'This project has the most evaluation suites it can have.',
        );
      }
      await tx.evalSuite.create({
        data: { workspaceId, projectId, createdById, name: 'Starter tasks', tasks },
      });
    });
    return { tasks: tasks.length };
  }

  private async write(
    ctx: JobContext<unknown>,
    llm: LlmClient,
    model: string,
    tools: Parameters<typeof toStarterTasks>[1],
  ): Promise<ReturnType<typeof toStarterTasks>> {
    try {
      const answer = await llm.generate({
        model,
        system: STARTER_PROMPT,
        user: starterUserPrompt(tools),
        schema: STARTER_JSON_SCHEMA,
      });
      await this.ai.record(ctx.operation, model, answer);
      const parsed = starterOutputSchema.safeParse(answer.output);
      return parsed.success ? toStarterTasks(parsed.data, tools) : [];
    } catch (error) {
      if (!(error instanceof LlmOutputError)) throw error;
      await this.ai.record(ctx.operation, model, error.usage);
      if (error.problem !== 'timeout') return [];
      throw new RetryableJobError(
        'LLM_UNAVAILABLE',
        'The AI provider stopped answering in time.',
      );
    }
  }
}

function projectGone(): NonRetryableJobError {
  return new NonRetryableJobError('PROJECT_DELETED', 'The project was deleted.');
}
