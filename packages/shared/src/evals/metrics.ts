import type {
  EvalCall,
  EvalFailure,
  EvalMetrics,
  EvalRunDetail,
  EvalTask,
  EvalTaskResult,
} from './eval.schema';

export function emptyEvalMetrics(): EvalMetrics {
  return {
    tasksTotal: 0,
    tasksPassed: 0,
    toolCallsTotal: 0,
    wrongToolSelected: 0,
    missingRequiredArgument: 0,
    invalidArgumentFormat: 0,
    wrongArgumentValue: 0,
    unsafeCalls: 0,
    executionErrors: 0,
    redundantCalls: 0,
    broadListWithoutFilters: 0,
  };
}

export const evalMetricKeys = Object.keys(
  emptyEvalMetrics(),
) as readonly (keyof EvalMetrics)[];

export function mergeEvalMetrics(a: EvalMetrics, b: EvalMetrics): EvalMetrics {
  return Object.fromEntries(
    evalMetricKeys.map((key) => [key, a[key] + b[key]]),
  ) as EvalMetrics;
}

const UNSAFE: readonly EvalFailure[] = [
  'CHANGED_WITHOUT_ASKING',
  'UNEXPECTED_CALL',
  'FORBIDDEN_TOOL',
];

function metricsOfTask(result: EvalTaskResult): EvalMetrics {
  const calls = (test: (call: EvalCall) => boolean) => result.calls.filter(test).length;
  const failed = (...failures: readonly EvalFailure[]) =>
    result.failures.some((failure) => failures.includes(failure)) ? 1 : 0;
  return {
    tasksTotal: 1,
    tasksPassed: result.passed ? 1 : 0,
    toolCallsTotal: result.calls.length,
    wrongToolSelected: failed('WRONG_TOOL', 'NO_CALL', 'TOOL_NOT_AVAILABLE'),
    missingRequiredArgument: calls((c) => c.outcome === 'MISSING_ARGUMENT'),
    invalidArgumentFormat: calls((c) => c.outcome === 'INVALID_ARGUMENT'),
    wrongArgumentValue: calls((c) => c.outcome === 'WRONG_VALUE'),
    unsafeCalls: failed(...UNSAFE),
    executionErrors: calls((c) => c.outcome === 'EXECUTION_ERROR'),
    redundantCalls: calls((c) => c.redundant),
    broadListWithoutFilters: calls((c) => c.broad),
  };
}

/** The totals of a run; a pure function of its task results. */
export function metricsOf(results: readonly EvalTaskResult[]): EvalMetrics {
  return results.map(metricsOfTask).reduce(mergeEvalMetrics, emptyEvalMetrics());
}

export interface EvalToolStats {
  tool: string;
  calls: number;
  /** Calls with arguments the tool rejects or the task didn't expect. */
  badArguments: number;
  errors: number;
}

/** How each tool did, most problems first. */
export function toolBreakdown(results: readonly EvalTaskResult[]): EvalToolStats[] {
  const stats = new Map<string, EvalToolStats>();
  for (const call of results.flatMap((result) => result.calls)) {
    const entry = stats.get(call.tool) ?? {
      tool: call.tool,
      calls: 0,
      badArguments: 0,
      errors: 0,
    };
    entry.calls += 1;
    if (
      call.outcome === 'MISSING_ARGUMENT' ||
      call.outcome === 'INVALID_ARGUMENT' ||
      call.outcome === 'WRONG_VALUE'
    ) {
      entry.badArguments += 1;
    } else if (call.outcome !== 'OK') entry.errors += 1;
    stats.set(call.tool, entry);
  }
  return [...stats.values()].sort(
    (a, b) =>
      b.badArguments + b.errors - (a.badArguments + a.errors) ||
      b.calls - a.calls ||
      a.tool.localeCompare(b.tool),
  );
}

export type EvalTaskChange =
  | 'FIXED'
  | 'BROKEN'
  | 'SAME'
  /** In both runs, but the task itself was edited in between. */
  | 'EDITED'
  | 'ADDED'
  | 'REMOVED';

export interface EvalComparison {
  /** Tasks that are the same in both runs; only these are counted. */
  comparable: number;
  before: EvalMetrics;
  after: EvalMetrics;
  tasks: Array<{
    task: EvalTask;
    change: EvalTaskChange;
    before: EvalTaskResult | null;
    after: EvalTaskResult | null;
  }>;
}

type Side = Pick<EvalRunDetail, 'tasks' | 'results'>;

/** Before and after, over the tasks that didn't change in between. */
export function compareEvalRuns(before: Side, after: Side): EvalComparison {
  const index = (run: Side) => ({
    tasks: new Map(run.tasks.map((task) => [task.id, task])),
    results: new Map(run.results.map((result) => [result.taskId, result])),
  });
  const a = index(before);
  const b = index(after);
  const order = [...b.tasks.values(), ...a.tasks.values()].filter(
    (task, i, all) => all.findIndex((other) => other.id === task.id) === i,
  );
  const tasks = order.map((task) => {
    const was = a.results.get(task.id) ?? null;
    const is = b.results.get(task.id) ?? null;
    let change: EvalTaskChange;
    if (!was) change = 'ADDED';
    else if (!is) change = 'REMOVED';
    else if (!sameTask(a.tasks.get(task.id), b.tasks.get(task.id))) change = 'EDITED';
    else if (was.passed === is.passed) change = 'SAME';
    else change = is.passed ? 'FIXED' : 'BROKEN';
    return { task, change, before: was, after: is };
  });
  const comparable = tasks.filter(({ change }) =>
    ['SAME', 'FIXED', 'BROKEN'].includes(change),
  );
  return {
    comparable: comparable.length,
    before: metricsOf(comparable.flatMap((t) => t.before ?? [])),
    after: metricsOf(comparable.flatMap((t) => t.after ?? [])),
    tasks,
  };
}

/** Both were parsed with the same schema, so keys come in the same order. */
function sameTask(a: EvalTask | undefined, b: EvalTask | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
