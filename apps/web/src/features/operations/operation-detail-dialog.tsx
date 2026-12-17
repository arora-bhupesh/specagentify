import {
  isOperationActive,
  type OperationDetail,
  operationTypeLabels,
} from '@specagentify/shared';
import { AlertTriangle, RotateCcw, Square } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { CopyButton } from '@/components/copy-button';
import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { describeError } from '@/lib/error-actions';
import { formatDateTime, formatDuration, formatMicroUsd } from '@/lib/format';
import { type OperationAction, useOperation, useOperationAction } from './api';
import { OperationProgressBar, OperationStatusBadge } from './operation-status';

const successCopy: Record<OperationAction, (op: OperationDetail) => string> = {
  retry: () => 'Retry queued',
  requeue: () => 'Requeued',
  cancel: (op) =>
    op.status === 'CANCELLED' ? 'Cancelled' : 'Cancelling after the current step',
};

export function OperationDetailDialog({
  id,
  onClose,
}: {
  id: string | null;
  onClose: () => void;
}) {
  const operation = useOperation(id);
  const data = operation.data;

  return (
    <Dialog open={id !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {data ? operationTypeLabels[data.type] : 'Operation'}
          </DialogTitle>
          <DialogDescription>
            {data?.summary ?? 'Details of one background operation.'}
          </DialogDescription>
        </DialogHeader>
        {operation.isError ? (
          <ErrorState
            error={operation.error}
            onRetry={() => void operation.refetch()}
          />
        ) : !data ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading operation">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="h-20 w-full" />
          </div>
        ) : (
          <OperationBody operation={data} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function OperationBody({ operation }: { operation: OperationDetail }) {
  const [confirmCancel, setConfirmCancel] = useState(false);
  const retry = useOperationAction('retry');
  const requeue = useOperationAction('requeue');
  const cancel = useOperationAction('cancel');

  const run = async (
    action: OperationAction,
    mutation: typeof retry,
  ): Promise<void> => {
    try {
      const result = await mutation.mutateAsync(operation.id);
      toast.success(successCopy[action](result));
    } catch (error) {
      const described = describeError(error);
      toast.error(described.title, { description: described.description });
    }
  };

  const active = isOperationActive(operation.status);
  const deadLettered = operation.deadLetteredAt !== null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <OperationStatusBadge operation={operation} />
        <span className="text-sm text-muted-foreground">
          Attempt {operation.attempt}
        </span>
        {operation.status === 'RUNNING' && operation.progress && (
          <OperationProgressBar progress={operation.progress} label="Progress" />
        )}
      </div>

      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
        <Timestamp label="Queued" iso={operation.queuedAt} />
        <Timestamp label="Started" iso={operation.startedAt} />
        <Timestamp label="Finished" iso={operation.finishedAt} />
        {operation.durationMs !== null && (
          <>
            <dt className="text-muted-foreground">Duration</dt>
            <dd className="tabular-nums">{formatDuration(operation.durationMs)}</dd>
          </>
        )}
        {operation.promptTokens !== null && (
          <>
            <dt className="text-muted-foreground">AI tokens</dt>
            <dd className="tabular-nums">
              {(
                operation.promptTokens + (operation.completionTokens ?? 0)
              ).toLocaleString()}
              {operation.costMicroUsd !== null &&
                ` (about ${formatMicroUsd(operation.costMicroUsd)})`}
            </dd>
          </>
        )}
        {operation.projectSlug && (
          <>
            <dt className="text-muted-foreground">Project</dt>
            <dd className="font-mono text-xs leading-5">{operation.projectSlug}</dd>
          </>
        )}
        <dt className="text-muted-foreground">ID</dt>
        <dd className="flex items-center gap-1 font-mono text-xs leading-5">
          <span className="truncate">{operation.id}</span>
          <CopyButton value={operation.id} label="Copy operation ID" />
        </dd>
      </dl>

      {operation.errorMessage && (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm"
        >
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 text-destructive" aria-hidden />
            {operation.status === 'FAILED' ? 'Why it failed' : 'Last error'}
          </div>
          <p className="mt-1">{operation.errorMessage}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {deadLettered
              ? 'It ran out of automatic retries. An owner or admin can requeue it once the cause is fixed.'
              : operation.status === 'FAILED'
                ? 'Fix the cause, then retry.'
                : 'It will be retried automatically.'}
            {operation.errorCode && (
              <span className="ml-1 font-mono">({operation.errorCode})</span>
            )}
          </p>
        </div>
      )}

      {operation.children.length > 0 && (
        <section aria-label="Steps" className="space-y-2">
          <h3 className="text-sm font-medium">Steps</h3>
          <ul className="divide-y rounded-md border text-sm">
            {operation.children.map((child) => (
              <li
                key={child.id}
                className="flex items-center justify-between gap-3 px-3 py-2"
              >
                <span className="truncate">
                  {child.summary ?? operationTypeLabels[child.type]}
                </span>
                <OperationStatusBadge operation={child} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {(active || operation.status === 'FAILED') && (
        <DialogFooter>
          {active && (
            <Can permission="import:run">
              <Button
                variant="outline"
                disabled={operation.cancelRequested || cancel.isPending}
                onClick={() => setConfirmCancel(true)}
              >
                <Square aria-hidden /> Cancel
              </Button>
            </Can>
          )}
          {operation.status === 'FAILED' &&
            (deadLettered ? (
              <Can permission="operations:manage">
                <Button
                  disabled={requeue.isPending}
                  onClick={() => void run('requeue', requeue)}
                >
                  <RotateCcw aria-hidden /> Requeue
                </Button>
              </Can>
            ) : (
              <Can permission="import:run">
                <Button
                  disabled={retry.isPending}
                  onClick={() => void run('retry', retry)}
                >
                  <RotateCcw aria-hidden /> Retry
                </Button>
              </Can>
            ))}
        </DialogFooter>
      )}

      <ConfirmDialog
        open={confirmCancel}
        onOpenChange={setConfirmCancel}
        title="Cancel this operation?"
        description={
          operation.status === 'RUNNING'
            ? 'It stops after the step it is working on. Work already done is kept.'
            : 'It will not run. You can start it again later.'
        }
        confirmLabel="Cancel operation"
        destructive
        pending={cancel.isPending}
        onConfirm={async () => {
          await run('cancel', cancel);
          setConfirmCancel(false);
        }}
      />
    </div>
  );
}

function Timestamp({ label, iso }: { label: string; iso: string | null }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd>
        {iso ? (
          <time dateTime={iso}>{formatDateTime(iso)}</time>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </dd>
    </>
  );
}
