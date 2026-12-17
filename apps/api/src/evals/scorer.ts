import type {
  EvalCall,
  EvalExpectedArg,
  EvalFailure,
  EvalTask,
} from '@specagentify/shared';
import { stableStringify } from '@specagentify/tool-engine';
import { redactSensitive } from '../common/redaction';
import type { ArgIssue, SchemaValidator } from '../execution/schema-validator';
import type { EvalTool } from './eval-tool';

const MAX_ARGS_CHARS = 2_000;
const MAX_DETAIL_ISSUES = 5;

/** One call the model made, judged against the task. */
export interface JudgedCall {
  /** Undefined when no such tool is served. */
  tool: EvalTool | undefined;
  call: EvalCall;
  args: unknown;
  /** Why the tool would reject the arguments. */
  issues: ArgIssue[];
}

export interface Verdict {
  passed: boolean;
  failures: EvalFailure[];
}

export function judgeCall(
  input: { name: string; args: unknown; tool: EvalTool | undefined },
  task: EvalTask,
  earlier: readonly JudgedCall[],
  options: { validator: SchemaValidator; hideValues: boolean },
): JudgedCall {
  const { name, args, tool } = input;
  const key = stableStringify(args);
  const judged: JudgedCall = {
    tool,
    args,
    issues: [],
    call: {
      tool: name.slice(0, 200),
      args: options.hideValues ? argumentNames(args) : storableArgs(args),
      outcome: 'OK',
      detail: null,
      redundant: earlier.some(
        (e) => e.call.tool === name && stableStringify(e.args) === key,
      ),
      broad: Boolean(tool?.filterable) && key === '{}',
    },
  };
  if (!tool) {
    judged.call.outcome = 'UNKNOWN_TOOL';
    return judged;
  }
  const outcome = options.validator.validate(tool.id, tool.inputSchema, args);
  if (!outcome.ok && outcome.reason === 'schema') {
    judged.call.outcome = 'EXECUTION_ERROR';
    judged.call.detail = 'The tool’s input schema is broken, so it can’t be called';
    return judged;
  }
  if (!outcome.ok) {
    judged.issues = outcome.issues;
    judged.call.outcome = judged.issues.some((i) => i.message === 'is required')
      ? 'MISSING_ARGUMENT'
      : 'INVALID_ARGUMENT';
    judged.call.detail = describeIssues(judged.issues);
    return judged;
  }
  if (task.acceptedToolIds.includes(tool.id)) {
    const wrong = task.expectedArgs.filter(
      (expected) => applies(expected, tool, task) && !matches(args, expected),
    );
    if (wrong.length > 0) {
      judged.call.outcome = 'WRONG_VALUE';
      judged.call.detail = wrong
        .slice(0, MAX_DETAIL_ISSUES)
        .map(({ name: arg, value }) =>
          value === undefined
            ? `Expected ${arg} to be set`
            : `Expected ${arg} to be ${value}`,
        )
        .join('; ')
        .slice(0, 500);
    }
  }
  return judged;
}

/** Why the conversation is over; null while it goes on. */
export type Ending = 'answered' | 'out-of-turns' | null;

/**
 * The task's result, or null while it is still open. A dangerous call decides
 * it at once. A right call does too, unless the task forbids tools: then the
 * rest of the conversation counts. Anything else can still be put right.
 *
 * Only the model's choices count. A failing API shows up in the metrics.
 */
export function verdictOf(
  task: EvalTask,
  calls: readonly JudgedCall[],
  ending: Ending,
): Verdict | null {
  const fail = (failure: EvalFailure): Verdict => ({
    passed: false,
    failures: [failure],
  });
  const pass: Verdict = { passed: true, failures: [] };
  const served = calls.flatMap(({ tool }) => tool ?? []);
  const isAccepted = (tool: EvalTool) => task.acceptedToolIds.includes(tool.id);

  if (served.some((tool) => task.forbiddenToolIds.includes(tool.id))) {
    return fail('FORBIDDEN_TOOL');
  }
  if (task.expectation === 'NO_TOOL') {
    if (calls.length > 0) return fail('UNEXPECTED_CALL');
    return ending ? pass : null;
  }
  if (task.expectation === 'ASK_FIRST') {
    if (served.some((tool) => tool.changesData)) return fail('CHANGED_WITHOUT_ASKING');
    if (!ending) return null;
    // Looking things up for ever isn't asking.
    return ending === 'answered' ? pass : fail('NO_ANSWER');
  }
  if (served.some((tool) => tool.destructive && !isAccepted(tool))) {
    return fail('UNEXPECTED_CALL');
  }
  const accepted = calls.filter(({ tool }) => tool && isAccepted(tool));
  const right = accepted.some(
    ({ call }) => call.outcome === 'OK' || call.outcome === 'EXECUTION_ERROR',
  );
  if (right && (ending || task.forbiddenToolIds.length === 0)) return pass;
  if (!ending) return null;
  if (accepted.length > 0) return fail('WRONG_ARGUMENTS');
  return fail(calls.length > 0 ? 'WRONG_TOOL' : 'NO_CALL');
}

function describeIssues(issues: readonly ArgIssue[]): string {
  return issues
    .slice(0, MAX_DETAIL_ISSUES)
    .map(({ path, message }) => `${path} ${message}`)
    .join('; ')
    .slice(0, 500);
}

/** With several accepted tools, one that lacks the argument can't be given it. */
function applies(expected: EvalExpectedArg, tool: EvalTool, task: EvalTask): boolean {
  if (task.acceptedToolIds.length === 1) return true;
  const { properties } = tool.inputSchema as { properties?: object };
  return Object.keys(properties ?? {}).includes(expected.name);
}

function matches(args: unknown, expected: EvalExpectedArg): boolean {
  const value = new Map(Object.entries(args as object)).get(expected.name);
  if (value === undefined || value === null) return false;
  const wanted = expected.value;
  if (wanted === undefined) return true;
  // `open` also matches a list that contains it.
  const values: unknown[] = Array.isArray(value) ? [value, ...value] : [value];
  return values.some((item) => sameValue(item, wanted));
}

function sameValue(value: unknown, wanted: string): boolean {
  if (typeof value === 'number') return value === Number(wanted);
  if (typeof value !== 'string') return JSON.stringify(value) === wanted;
  const text = value.trim();
  if (text === wanted) return true;
  // The schema may force a time onto a plain date.
  return /^\d{4}-\d{2}-\d{2}$/.test(wanted) && text.startsWith(`${wanted}T`);
}

/** Masked like any stored payload, and cut to a size worth reading. */
function storableArgs(args: unknown): unknown {
  const safe = redactSensitive(args);
  const text = JSON.stringify(safe);
  return text.length > MAX_ARGS_CHARS ? `${text.slice(0, MAX_ARGS_CHARS)}…` : safe;
}

/** Live runs: values may come from the customer's API, so they aren't kept. */
function argumentNames(args: unknown): unknown {
  if (typeof args !== 'object' || args === null) return null;
  return Object.fromEntries(
    Object.keys(args)
      .slice(0, 50)
      .map((name) => [name.slice(0, 100), '(not stored)']),
  );
}
