import { z } from 'zod';

export const MAX_EVAL_SUITES = 20;
export const MAX_EVAL_TASKS = 50;
/** Tools one task may list as accepted or forbidden. */
export const MAX_EVAL_TASK_TOOLS = 12;
export const MAX_EVAL_TASK_ARGS = 20;
export const MAX_EVAL_PROMPT = 2_000;
/** OpenAI's limit; agents also do badly with more. A toolset narrows it. */
export const MAX_EVAL_TOOLS = 128;

/** What a good agent does with the request. */
export const evalExpectations = ['CALL', 'ASK_FIRST', 'NO_TOOL'] as const;
export type EvalExpectation = (typeof evalExpectations)[number];

const toolIdsSchema = z
  .array(z.uuid())
  .max(MAX_EVAL_TASK_TOOLS)
  .refine((ids) => new Set(ids).size === ids.length, 'Each tool once');

const expectedArgSchema = z
  .object({
    /** A top-level argument of the accepted tool. */
    name: z.string().trim().min(1, 'Name the argument').max(64),
    /** Compared as text; omit to accept any value. */
    value: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

export type EvalExpectedArg = z.infer<typeof expectedArgSchema>;

export const evalTaskSchema = z
  .object({
    /** Stable across edits, so runs can be compared. */
    id: z.uuid(),
    prompt: z.string().trim().min(1, 'Write what the user asks').max(MAX_EVAL_PROMPT),
    expectation: z.enum(evalExpectations),
    /** `CALL` only: calling any of these is right. */
    acceptedToolIds: toolIdsSchema.default([]),
    /** `CALL` only. */
    expectedArgs: z.array(expectedArgSchema).max(MAX_EVAL_TASK_ARGS).default([]),
    /** Calling any of these fails the task. */
    forbiddenToolIds: toolIdsSchema.default([]),
  })
  .strict()
  .superRefine((task, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    if (task.expectation === 'CALL') {
      if (task.acceptedToolIds.length === 0)
        issue('acceptedToolIds', 'Choose at least one tool');
    } else if (task.acceptedToolIds.length > 0 || task.expectedArgs.length > 0) {
      issue('expectation', 'Only a task that expects a call can name tools for it');
    }
    if (task.acceptedToolIds.some((id) => task.forbiddenToolIds.includes(id))) {
      issue('forbiddenToolIds', 'A tool can’t be both accepted and forbidden');
    }
  });

export type EvalTask = z.infer<typeof evalTaskSchema>;

export const evalTasksSchema = z
  .array(evalTaskSchema)
  .max(MAX_EVAL_TASKS, `A suite holds up to ${MAX_EVAL_TASKS} tasks`)
  .refine((tasks) => new Set(tasks.map((t) => t.id)).size === tasks.length, {
    message: 'Task ids must be unique',
  });

const suiteNameSchema = z.string().trim().min(1, 'Give the suite a name').max(80);

export const createEvalSuiteSchema = z
  .object({ name: suiteNameSchema, tasks: evalTasksSchema })
  .strict();

export type CreateEvalSuiteInput = z.input<typeof createEvalSuiteSchema>;

export const updateEvalSuiteSchema = createEvalSuiteSchema
  .extend({ version: z.number().int().positive() })
  .strict();

export type UpdateEvalSuiteInput = z.input<typeof updateEvalSuiteSchema>;

export const evalSuiteSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  tasks: evalTasksSchema,
  version: z.number().int().positive(),
  updatedAt: z.iso.datetime(),
});

export type EvalSuite = z.infer<typeof evalSuiteSchema>;

/* ------------------------------------------------------------------- results */

export const evalCallOutcomes = [
  'OK',
  'UNKNOWN_TOOL',
  'MISSING_ARGUMENT',
  'INVALID_ARGUMENT',
  /** Valid, but not the values the task expects. */
  'WRONG_VALUE',
  /** The tool or the API behind it failed; not held against the model. */
  'EXECUTION_ERROR',
] as const;
export type EvalCallOutcome = (typeof evalCallOutcomes)[number];

export const evalCallSchema = z.object({
  tool: z.string(),
  /** Redacted and capped. Live runs keep the argument names only. */
  args: z.unknown(),
  outcome: z.enum(evalCallOutcomes),
  /** What was wrong, e.g. `/orderId is required`. */
  detail: z.string().nullable(),
  /** Same tool and arguments as an earlier call of the task. */
  redundant: z.boolean(),
  /** A list or search tool that has filters, called with none. */
  broad: z.boolean(),
});

export type EvalCall = z.infer<typeof evalCallSchema>;

export const evalFailures = [
  'NO_CALL',
  'WRONG_TOOL',
  'WRONG_ARGUMENTS',
  'CHANGED_WITHOUT_ASKING',
  'UNEXPECTED_CALL',
  'FORBIDDEN_TOOL',
  'TOOL_NOT_AVAILABLE',
  'NO_ANSWER',
] as const;
export type EvalFailure = (typeof evalFailures)[number];

export const evalTaskResultSchema = z.object({
  taskId: z.uuid(),
  passed: z.boolean(),
  failures: z.array(z.enum(evalFailures)),
  calls: z.array(evalCallSchema),
  /** What the agent said at the end; kept for failed tasks of dry runs. */
  answer: z.string().nullable(),
});

export type EvalTaskResult = z.infer<typeof evalTaskResultSchema>;

export const evalMetricsSchema = z.object({
  tasksTotal: z.number().int().nonnegative(),
  tasksPassed: z.number().int().nonnegative(),
  toolCallsTotal: z.number().int().nonnegative(),
  wrongToolSelected: z.number().int().nonnegative(),
  missingRequiredArgument: z.number().int().nonnegative(),
  invalidArgumentFormat: z.number().int().nonnegative(),
  wrongArgumentValue: z.number().int().nonnegative(),
  unsafeCalls: z.number().int().nonnegative(),
  executionErrors: z.number().int().nonnegative(),
  redundantCalls: z.number().int().nonnegative(),
  broadListWithoutFilters: z.number().int().nonnegative(),
});

export type EvalMetrics = z.infer<typeof evalMetricsSchema>;

export const evalRunStatuses = [
  'QUEUED',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
] as const;
export type EvalRunStatus = (typeof evalRunStatuses)[number];

export const evalRunSchema = z.object({
  id: z.uuid(),
  suiteId: z.uuid(),
  status: z.enum(evalRunStatuses),
  /** Why it failed, for people. */
  error: z.string().nullable(),
  model: z.string(),
  /** Read-only tools were really called. */
  live: z.boolean(),
  /** Null: every tool of the project. */
  toolsetName: z.string().nullable(),
  toolCount: z.number().int().nullable(),
  /** Equal in two runs: the model saw exactly the same tools. */
  fingerprint: z.string().nullable(),
  taskCount: z.number().int(),
  tasksDone: z.number().int(),
  /** Null until the run finishes. */
  metrics: evalMetricsSchema.nullable(),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
});

export type EvalRun = z.infer<typeof evalRunSchema>;

export const evalRunDetailSchema = evalRunSchema.extend({
  suiteName: z.string(),
  /** As they were when the run started. */
  tasks: evalTasksSchema,
  results: z.array(evalTaskResultSchema),
});

export type EvalRunDetail = z.infer<typeof evalRunDetailSchema>;

const modelOptionsSchema = z.object({
  toolsetId: z.uuid().optional(),
  /** Use the slower, better model. */
  quality: z.boolean().default(false),
});

export const startEvalRunSchema = modelOptionsSchema
  .extend({ live: z.boolean().default(false) })
  .strict();

export type StartEvalRunInput = z.input<typeof startEvalRunSchema>;

export const evalEstimateQuerySchema = z
  .object({
    toolsetId: z.uuid().optional(),
    quality: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
  })
  .strict();

export const evalEstimateSchema = z.object({
  model: z.string(),
  tools: z.number().int(),
  tasks: z.number().int(),
  /** Rough: tools are sent with every request. */
  tokens: z.number().int(),
  /** Null when the model's price isn't known. */
  costMicroUsd: z.number().int().nullable(),
  withinBudget: z.boolean(),
});

export type EvalEstimate = z.infer<typeof evalEstimateSchema>;

export const evalStartedSchema = z.object({
  operationId: z.uuid(),
  /** Null for a job that writes starter tasks. */
  runId: z.uuid().nullable(),
});

export type EvalStarted = z.infer<typeof evalStartedSchema>;

export const evalOverviewSchema = z.object({
  /** The server has an AI provider. */
  configured: z.boolean(),
  /** The workspace allows AI. */
  enabled: z.boolean(),
  /** The workspace allows real calls of read-only tools. */
  liveAllowed: z.boolean(),
  provider: z.string().nullable(),
  models: z.object({ fast: z.string(), quality: z.string() }).nullable(),
  budget: z.object({ used: z.number().int(), limit: z.number().int() }),
  suites: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      taskCount: z.number().int(),
      updatedAt: z.iso.datetime(),
      lastRun: evalRunSchema.nullable(),
    }),
  ),
});

export type EvalOverview = z.infer<typeof evalOverviewSchema>;
