import type { EvalRun } from '@specagentify/shared';
import {
  OperationProgressBar,
  OperationStatusBadge,
} from '@/features/operations/operation-status';
import { isRunActive } from './api';
import { passRate } from './labels';

/** The score once there is one; until then, where the run stands. */
export function RunStatus({ run }: { run: EvalRun }) {
  if (run.metrics) {
    const { tasksPassed, tasksTotal } = run.metrics;
    return (
      <span className="tabular-nums">
        <strong>{passRate(run.metrics)}</strong>{' '}
        <span className="text-muted-foreground">
          ({tasksPassed}/{tasksTotal})
        </span>
      </span>
    );
  }
  if (isRunActive(run)) {
    return (
      <OperationProgressBar
        progress={{ done: run.tasksDone, total: run.taskCount }}
        label="Tasks done"
      />
    );
  }
  return (
    <OperationStatusBadge
      operation={{ status: run.status, deadLetteredAt: null, cancelRequested: false }}
    />
  );
}

/** "claude-haiku-5-5 · Support bot · live". */
export function runSettings(run: EvalRun): string {
  return [
    run.model,
    run.toolsetName ?? 'All tools',
    ...(run.live ? ['live'] : []),
  ].join(' · ');
}
