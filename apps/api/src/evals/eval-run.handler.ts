import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EvalRun, Prisma } from '@specagentify/database';
import {
  can,
  type EvalFailure,
  type EvalTask,
  type EvalTaskResult,
  evalTaskResultSchema,
  evalTasksSchema,
  executionErrorCatalogue,
  MAX_EVAL_TOOLS,
  metricsOf,
} from '@specagentify/shared';
import type { z } from 'zod';
import type { UserPrincipal } from '../auth/principal';
import type { AppEnv } from '../config/env';
import { AiUsage } from '../enrichment/llm/ai-usage.service';
import {
  LLM_CLIENT,
  type LlmClient,
  type LlmMessage,
  LlmOutputError,
  type LlmToolResult,
  type LlmTurn,
} from '../enrichment/llm/llm-client';
import { ExecutionService } from '../execution/execution.service';
import { SchemaValidator } from '../execution/schema-validator';
import { NonRetryableJobError, RetryableJobError } from '../jobs/errors';
import { JobHandler, type JobContext } from '../jobs/job-handler.decorator';
import { runPool } from '../jobs/run-pool';
import { errorResult, toCallToolResult } from '../mcp/call-result.mapper';
import { PrismaService } from '../prisma/prisma.service';
import { effectiveSettings } from '../workspaces/workspace-settings';
import { evalRunJob } from './eval-jobs';
import type { EvalTool } from './eval-tool';
import { type EvalSetup, EvalTools } from './eval-tools.service';
import { sampleOf } from './sample';
import { judgeCall, type JudgedCall, type Verdict, verdictOf } from './scorer';

type Input = z.output<typeof evalRunJob.input>;

/** Well under the broker's 30-minute limit, calls in flight included. */
const RUN_TIME_MS = 15 * 60_000;
const MAX_TURNS = 5;
/** One slow task fails alone; this many means the provider is down. */
const MAX_TIMEOUTS_IN_A_ROW = 3;
const MAX_CALLS_PER_TURN = 10;
/** Tool results shown to the model under test. */
const MAX_RESULT_CHARS = 8_000;
const MAX_ANSWER_CHARS = 2_000;
const FOREIGN_KEY_VIOLATION = 'P2003';

interface Session {
  ctx: JobContext<Input>;
  run: EvalRun;
  setup: EvalSetup;
  byName: Map<string, EvalTool>;
  /** One per run: it caches by tool id. */
  validator: SchemaValidator;
  timeouts: number;
}

/**
 * Runs a suite (S17): each task is a short conversation with the model under
 * test, using the tools MCP serves. Calls are checked and scored; none reach
 * the customer's API except read-only ones in a live run.
 */
@Injectable()
@JobHandler(evalRunJob)
export class EvalRunHandler {
  private readonly concurrency: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiUsage,
    private readonly tools: EvalTools,
    private readonly execution: ExecutionService,
    @Inject(LLM_CLIENT) private readonly llm: LlmClient | null,
    config: ConfigService<AppEnv, true>,
  ) {
    this.concurrency = config.get('LLM_MAX_CONCURRENCY', { infer: true });
  }

  async run(ctx: JobContext<Input>): Promise<{ passed: number; tasks: number }> {
    const { workspaceId } = ctx.operation;
    if (!this.llm) {
      throw new NonRetryableJobError(
        'AI_NOT_CONFIGURED',
        'This server has no AI provider.',
      );
    }
    const run = await this.prisma.evalRun.findFirst({
      where: { id: ctx.input.runId, workspaceId },
    });
    if (!run) throw runGone();
    const tasks = evalTasksSchema.parse(run.tasks);
    const setup = await this.tools.load(workspaceId, run.projectId, run.toolsetId);
    if (setup.tools.length === 0 || setup.tools.length > MAX_EVAL_TOOLS) {
      throw new NonRetryableJobError(
        'EVAL_NOT_RUNNABLE',
        `An evaluation needs between 1 and ${MAX_EVAL_TOOLS} enabled tools; this one has ${setup.tools.length}.`,
      );
    }
    const finished = await this.prepare(run, setup);
    const session: Session = {
      ctx,
      run,
      setup,
      byName: new Map(setup.tools.map((tool) => [tool.name, tool])),
      validator: new SchemaValidator(),
      timeouts: 0,
    };

    await ctx.setProgress(finished.size, tasks.length);
    const left = await runPool(
      tasks.filter((task) => !finished.has(task.id)),
      { concurrency: this.concurrency, stopAt: Date.now() + RUN_TIME_MS },
      async (task) => {
        await this.assertMayContinue(session);
        const result = await this.runTask(session, task);
        await this.save(run, result);
        finished.add(task.id);
        await ctx.setProgress(finished.size, tasks.length);
      },
    );
    if (left.length > 0) {
      throw new RetryableJobError(
        'EVAL_TOOK_TOO_LONG',
        'The evaluation took more than 15 minutes; it continues with the remaining tasks.',
      );
    }

    const rows = await this.prisma.evalTaskResult.findMany({
      where: { workspaceId, runId: run.id },
    });
    const metrics = metricsOf(rows.map((row) => evalTaskResultSchema.parse(row)));
    await this.prisma.evalRun.updateMany({
      where: { id: run.id, workspaceId },
      data: { metrics, finishedAt: new Date() },
    });
    return { passed: metrics.tasksPassed, tasks: metrics.tasksTotal };
  }

  /**
   * The tasks an earlier attempt finished. When the tools changed since then,
   * those results are dropped: one run never mixes two versions.
   */
  private prepare(run: EvalRun, setup: EvalSetup): Promise<Set<string>> {
    const { id, workspaceId } = run;
    return this.prisma.$transaction(async (tx) => {
      if (run.fingerprint !== setup.fingerprint) {
        await tx.evalTaskResult.deleteMany({ where: { workspaceId, runId: id } });
        await tx.evalRun.updateMany({
          where: { id, workspaceId },
          data: { fingerprint: setup.fingerprint, toolCount: setup.tools.length },
        });
      }
      const rows = await tx.evalTaskResult.findMany({
        where: { workspaceId, runId: id },
        select: { taskId: true },
      });
      return new Set(rows.map((row) => row.taskId));
    });
  }

  /** `skipDuplicates`: a lost attempt may still be finishing the same task. */
  private async save(run: EvalRun, result: EvalTaskResult): Promise<void> {
    try {
      await this.prisma.evalTaskResult.createMany({
        data: [
          {
            workspaceId: run.workspaceId,
            runId: run.id,
            ...result,
            calls: result.calls as Prisma.InputJsonValue,
          },
        ],
        skipDuplicates: true,
      });
    } catch (error) {
      if ((error as { code?: string }).code === FOREIGN_KEY_VIOLATION) throw runGone();
      throw error;
    }
  }

  private async runTask(session: Session, task: EvalTask): Promise<EvalTaskResult> {
    const { setup, run, validator } = session;
    const judged: JudgedCall[] = [];
    let answer = '';
    const done = ({ passed, failures }: Verdict): EvalTaskResult => ({
      taskId: task.id,
      passed,
      failures,
      calls: judged.map(({ call }) => call),
      // A live answer can repeat the customer's data.
      answer: passed || run.live || !answer ? null : answer.slice(0, MAX_ANSWER_CHARS),
    });
    const failed = (failure: EvalFailure) =>
      done({ passed: false, failures: [failure] });

    if (
      task.expectation === 'CALL' &&
      !setup.tools.some((tool) => task.acceptedToolIds.includes(tool.id))
    ) {
      return failed('TOOL_NOT_AVAILABLE');
    }

    const messages: LlmMessage[] = [{ role: 'user', text: task.prompt }];
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const reply = await this.ask(session, messages);
      if (!reply) return failed('NO_ANSWER');
      answer = reply.text;
      if (reply.calls.length === 0) return done(verdictOf(task, judged, 'answered')!);
      const results: LlmToolResult[] = [];
      for (const [index, { id, name, args }] of reply.calls.entries()) {
        if (index >= MAX_CALLS_PER_TURN) {
          results.push({ id, text: 'Too many calls at once.', isError: true });
          continue;
        }
        const tool = session.byName.get(name);
        const call = judgeCall({ name, args, tool }, task, judged, {
          validator,
          hideValues: run.live,
        });
        judged.push(call);
        results.push({ id, ...(await this.respond(session, task, call)) });
      }
      const verdict = verdictOf(task, judged, null);
      if (verdict) return done(verdict);
      messages.push({ role: 'assistant', raw: reply.raw }, { role: 'tools', results });
    }
    return done(verdictOf(task, judged, 'out-of-turns')!);
  }

  /** Null when the model refused, was cut off or took too long. */
  private async ask(session: Session, messages: LlmMessage[]): Promise<LlmTurn | null> {
    const { ctx, run, setup } = session;
    try {
      const reply = await this.llm!.converse({
        model: run.model,
        system: setup.system,
        tools: setup.tools.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        })),
        messages,
      });
      await this.ai.record(ctx.operation, run.model, reply);
      session.timeouts = 0;
      return reply;
    } catch (error) {
      if (!(error instanceof LlmOutputError)) throw error;
      await this.ai.record(ctx.operation, run.model, error.usage);
      session.timeouts = error.problem === 'timeout' ? session.timeouts + 1 : 0;
      if (session.timeouts >= MAX_TIMEOUTS_IN_A_ROW) {
        throw new RetryableJobError(
          'LLM_UNAVAILABLE',
          'The AI provider stopped answering in time.',
        );
      }
      return null;
    }
  }

  /** What the model sees after a call; a live call may change its outcome. */
  private async respond(
    session: Session,
    task: EvalTask,
    judged: JudgedCall,
  ): Promise<{ text: string; isError: boolean }> {
    const { tool, call, issues } = judged;
    if (!tool) return { text: `Unknown tool: ${call.tool}`, isError: true };
    if (issues.length > 0) {
      return asText(
        errorResult({ code: 'ARGS_INVALID', details: { issues } }, MAX_RESULT_CHARS),
      );
    }
    if (call.outcome === 'EXECUTION_ERROR') {
      return { text: 'This tool can’t be called.', isError: true };
    }
    // The only way out to a customer's API: a live run AND a read-only method.
    if (
      session.run.live &&
      tool.mayRunLive &&
      !task.forbiddenToolIds.includes(tool.id)
    ) {
      await this.assertMayRunLive(session.run);
      const result = await this.execution.execute({
        caller: 'eval',
        principal: starterOf(session.run),
        workspaceId: session.run.workspaceId,
        projectId: session.run.projectId,
        toolId: tool.id,
        ...(session.setup.toolset ? { toolsetId: session.setup.toolset.id } : {}),
        args: judged.args,
      });
      if (!result.ok) {
        call.outcome = 'EXECUTION_ERROR';
        // The fixed text, not the call's own: that one can quote live data.
        const why = result.error && executionErrorCatalogue[result.error.code].message;
        const status = result.http && `HTTP ${result.http.status}`;
        call.detail = [why, status].filter(Boolean).join(', ') || null;
      }
      return asText(toCallToolResult(result, { maxChars: MAX_RESULT_CHARS }));
    }
    const sample = tool.outputSchema ? sampleOf(tool.outputSchema) : { ok: true };
    return { text: JSON.stringify(sample).slice(0, MAX_RESULT_CHARS), isError: false };
  }

  /** Before every task, so cancelling or opting out works mid-run. */
  private async assertMayContinue({ ctx, run }: Session): Promise<void> {
    const { id, workspaceId } = run;
    await ctx.throwIfCancelled();
    await this.ai.assertUsable(workspaceId);
    const alive = await this.prisma.evalRun.findFirst({
      where: { id, workspaceId, suite: { project: { deletedAt: null } } },
      select: { id: true },
    });
    if (!alive) throw runGone();
  }

  /** Before every live call: the switch, and the starter's current role. */
  private async assertMayRunLive(run: EvalRun): Promise<void> {
    const { workspaceId, createdById } = run;
    const member = createdById
      ? await this.prisma.workspaceMember.findFirst({
          where: { workspaceId, userId: createdById },
          select: { role: true, workspace: { select: { settings: true } } },
        })
      : null;
    if (
      !member ||
      !can(member.role, 'tools:write') ||
      !effectiveSettings(member.workspace.settings).aiLiveEvals
    ) {
      throw new NonRetryableJobError(
        'EVAL_LIVE_NOT_ALLOWED',
        'Live evaluations were turned off, or the person who started this one can’t run them any more.',
      );
    }
  }
}

/** Live calls run as the person who started the run, never with more rights. */
function starterOf(run: EvalRun): UserPrincipal {
  return {
    kind: 'user',
    userId: run.createdById!,
    email: '',
    aal: null,
    amr: [],
    sessionId: null,
    isDevBypass: false,
  };
}

function asText(result: ReturnType<typeof errorResult>): {
  text: string;
  isError: boolean;
} {
  return {
    text: result.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n'),
    isError: result.isError === true,
  };
}

function runGone(): NonRetryableJobError {
  return new NonRetryableJobError('EVAL_DELETED', 'The evaluation was deleted.');
}
