import {
  type Operation,
  type OperationProgress,
  operationStatusLabels,
} from '@specagentify/shared';
import { Badge } from '@/components/ui/badge';

const variants = {
  QUEUED: 'outline',
  RUNNING: 'secondary',
  SUCCEEDED: 'success',
  FAILED: 'destructive',
  CANCELLED: 'outline',
} as const;

export function OperationStatusBadge({
  operation,
}: {
  operation: Pick<Operation, 'status' | 'deadLetteredAt' | 'cancelRequested'>;
}) {
  if (operation.deadLetteredAt) {
    return <Badge variant="destructive">Out of retries</Badge>;
  }
  if (operation.status === 'RUNNING' && operation.cancelRequested) {
    return <Badge variant="warning">Cancelling</Badge>;
  }
  return (
    <Badge variant={variants[operation.status]}>
      {operationStatusLabels[operation.status]}
    </Badge>
  );
}

export function OperationProgressBar({
  progress,
  label,
}: {
  progress: OperationProgress;
  label: string;
}) {
  const percent =
    progress.total > 0
      ? Math.min(100, Math.round((progress.done / progress.total) * 100))
      : 0;
  return (
    <div className="flex items-center gap-2">
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-valuenow={progress.done}
        aria-valuetext={`${progress.done} of ${progress.total}`}
        className="h-1.5 w-24 overflow-hidden rounded-full bg-secondary"
      >
        <div
          className="h-full bg-primary transition-[width]"
          style={{ width: `${percent}%` }}
        />
      </div>
      <span className="text-xs tabular-nums text-muted-foreground">
        {progress.done}/{progress.total}
      </span>
    </div>
  );
}
