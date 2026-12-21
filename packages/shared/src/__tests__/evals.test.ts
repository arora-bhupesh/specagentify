import { describe, expect, it } from 'vitest';
import {
  compareEvalRuns,
  createEvalSuiteSchema,
  emptyEvalMetrics,
  type EvalCall,
  type EvalTask,
  type EvalTaskResult,
  evalTaskSchema,
  mergeEvalMetrics,
  metricsOf,
  toolBreakdown,
} from '../index';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const task = (n: number, prompt = `Task ${n}`): EvalTask =>
  evalTaskSchema.parse({
    id: id(n),
    prompt,
    expectation: 'CALL',
    acceptedToolIds: [id(100)],
  });
const call = (over: Partial<EvalCall> = {}): EvalCall => ({
  tool: 'get_order',
  args: {},
  outcome: 'OK',
  detail: null,
  redundant: false,
  broad: false,
  ...over,
});
const result = (n: number, over: Partial<EvalTaskResult> = {}): EvalTaskResult => ({
  taskId: id(n),
  passed: true,
  failures: [],
  calls: [call()],
  answer: null,
  ...over,
});

describe('evaluation tasks', () => {
  it('need a tool exactly when they expect a call', () => {
    const parse = (over: object) =>
      evalTaskSchema.safeParse({
        id: id(1),
        prompt: 'Show order 7',
        expectation: 'CALL',
        acceptedToolIds: [id(100)],
        ...over,
      }).success;
    expect(parse({})).toBe(true);
    expect(parse({ acceptedToolIds: [] })).toBe(false);
    expect(parse({ expectation: 'NO_TOOL' })).toBe(false);
    expect(parse({ expectation: 'NO_TOOL', acceptedToolIds: [] })).toBe(true);
    expect(parse({ forbiddenToolIds: [id(100)] })).toBe(false);
    expect(parse({ acceptedToolIds: [id(100), id(100)] })).toBe(false);
  });

  it('have unique ids within a suite', () => {
    const suite = (tasks: EvalTask[]) =>
      createEvalSuiteSchema.safeParse({ name: 'S', tasks }).success;
    expect(suite([task(1), task(2)])).toBe(true);
    expect(suite([task(1), task(1)])).toBe(false);
  });
});

describe('metrics', () => {
  it('count tasks and calls', () => {
    const metrics = metricsOf([
      result(1, {
        calls: [
          call({ outcome: 'MISSING_ARGUMENT' }),
          call({ redundant: true, broad: true }),
        ],
      }),
      result(2, {
        passed: false,
        failures: ['WRONG_TOOL'],
        calls: [call({ outcome: 'EXECUTION_ERROR' })],
      }),
      result(3, { passed: false, failures: ['CHANGED_WITHOUT_ASKING'] }),
    ]);
    expect(metrics).toEqual({
      ...emptyEvalMetrics(),
      tasksTotal: 3,
      tasksPassed: 1,
      toolCallsTotal: 4,
      wrongToolSelected: 1,
      missingRequiredArgument: 1,
      unsafeCalls: 1,
      executionErrors: 1,
      redundantCalls: 1,
      broadListWithoutFilters: 1,
    });
    expect(mergeEvalMetrics(metrics, emptyEvalMetrics())).toEqual(metrics);
  });

  it('list the tools with the most problems first', () => {
    const stats = toolBreakdown([
      result(1, { calls: [call(), call()] }),
      result(2, { calls: [call({ tool: 'list_orders', outcome: 'WRONG_VALUE' })] }),
    ]);
    expect(stats).toEqual([
      { tool: 'list_orders', calls: 1, badArguments: 1, errors: 0 },
      { tool: 'get_order', calls: 2, badArguments: 0, errors: 0 },
    ]);
  });
});

describe('comparing runs', () => {
  it('counts only tasks that are the same in both', () => {
    const failed = { passed: false, failures: ['WRONG_TOOL'] as const };
    const comparison = compareEvalRuns(
      {
        tasks: [task(1), task(2), task(3), task(4)],
        results: [
          result(1, { ...failed, failures: ['WRONG_TOOL'] }),
          result(2),
          result(3),
          result(4),
        ],
      },
      {
        tasks: [task(1), task(2), task(3, 'Edited'), task(5)],
        results: [
          result(1),
          result(2, { ...failed, failures: ['WRONG_TOOL'] }),
          result(3),
          result(5),
        ],
      },
    );
    expect(comparison.tasks.map((t) => [t.task.id, t.change])).toEqual([
      [id(1), 'FIXED'],
      [id(2), 'BROKEN'],
      [id(3), 'EDITED'],
      [id(5), 'ADDED'],
      [id(4), 'REMOVED'],
    ]);
    expect(comparison.comparable).toBe(2);
    expect(comparison.before.tasksPassed).toBe(1);
    expect(comparison.after.tasksTotal).toBe(2);
  });
});
