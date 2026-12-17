import type { Operation } from '@specagentify/shared';
import { OperationProgressBar } from '@/features/operations/operation-status';

/** What the latest AI run is doing, or why it failed. */
export function RunProgress({ run }: { run: Operation | undefined }) {
  if (run?.status === 'QUEUED' || run?.status === 'RUNNING') {
    return (
      <div role="status" className="flex flex-wrap items-center gap-3 text-sm">
        {run.status === 'QUEUED' ? 'Waiting to start…' : 'Writing suggestions…'}
        {run.progress && (
          <OperationProgressBar progress={run.progress} label="Tools covered" />
        )}
      </div>
    );
  }
  if (run?.status === 'FAILED') {
    return (
      <p className="text-sm text-destructive">
        The last AI run failed: {run.errorMessage ?? 'unknown error'}
      </p>
    );
  }
  return null;
}
