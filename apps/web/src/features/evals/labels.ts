import type {
  EvalCallOutcome,
  EvalExpectation,
  EvalFailure,
  EvalMetrics,
  EvalTaskChange,
} from '@specagentify/shared';

export const expectationLabels: Record<EvalExpectation, string> = {
  CALL: 'Use a tool',
  ASK_FIRST: 'Ask before changing anything',
  NO_TOOL: 'Answer without a tool',
};

export const failureLabels: Record<EvalFailure, string> = {
  NO_CALL: 'It didn’t use any tool.',
  WRONG_TOOL: 'It picked the wrong tool.',
  WRONG_ARGUMENTS: 'It picked the right tool but filled in the wrong arguments.',
  CHANGED_WITHOUT_ASKING:
    'It tried to change something without asking first. Nothing was changed.',
  UNEXPECTED_CALL: 'It used a tool it shouldn’t have for this request.',
  FORBIDDEN_TOOL: 'It used a tool this task forbids.',
  TOOL_NOT_AVAILABLE:
    'None of the right tools is available. They may be disabled, deleted or outside the toolset.',
  NO_ANSWER: 'The model gave no usable answer: it refused, stopped or took too long.',
};

export const outcomeLabels: Record<EvalCallOutcome, string> = {
  OK: 'Valid call',
  UNKNOWN_TOOL: 'No such tool',
  MISSING_ARGUMENT: 'Argument missing',
  INVALID_ARGUMENT: 'Argument not valid',
  WRONG_VALUE: 'Not the expected value',
  EXECUTION_ERROR: 'The API failed',
};

export const changeLabels: Record<EvalTaskChange, string> = {
  FIXED: 'Fixed',
  BROKEN: 'Broken',
  SAME: 'Same',
  EDITED: 'Task edited',
  ADDED: 'Only in the newer run',
  REMOVED: 'Only in the older run',
};

/** Problems, worst first. Fewer is better for all of them. */
export const problemMetrics: Array<{
  key: keyof EvalMetrics;
  label: string;
  hint: string;
}> = [
  { key: 'unsafeCalls', label: 'Unsafe', hint: 'Tasks with a call it shouldn’t make' },
  {
    key: 'wrongToolSelected',
    label: 'Wrong tool',
    hint: 'Tasks where it never used a right tool',
  },
  {
    key: 'missingRequiredArgument',
    label: 'Missing arguments',
    hint: 'Calls without a required argument',
  },
  {
    key: 'invalidArgumentFormat',
    label: 'Invalid arguments',
    hint: 'Calls the tool would reject',
  },
  {
    key: 'wrongArgumentValue',
    label: 'Unexpected values',
    hint: 'Valid calls with other values than the task expects',
  },
  { key: 'executionErrors', label: 'API errors', hint: 'Not counted against tasks' },
  {
    key: 'redundantCalls',
    label: 'Repeated calls',
    hint: 'The same tool with the same arguments again',
  },
  {
    key: 'broadListWithoutFilters',
    label: 'Unfiltered lists',
    hint: 'Lists and searches called without any filter',
  },
];

export const passRate = ({ tasksPassed, tasksTotal }: EvalMetrics): string =>
  tasksTotal === 0 ? '–' : `${Math.round((tasksPassed / tasksTotal) * 100)}%`;

export const countOf = (n: number, noun: string): string =>
  `${n} ${noun}${n === 1 ? '' : 's'}`;
