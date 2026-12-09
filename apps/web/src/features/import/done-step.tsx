import { importStatsSchema, isOperationActive } from '@specagentify/shared';
import { CheckCircle2, XCircle } from 'lucide-react';
import { Link } from 'react-router-dom';
import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useOperation } from '@/features/operations/api';
import { OperationProgressBar } from '@/features/operations/operation-status';

export function DoneStep({
  slug,
  operationId,
  onRestart,
}: {
  slug: string;
  operationId: string;
  onRestart: () => void;
}) {
  const operation = useOperation(operationId);
  const operationsLink = `/operations?op=${operationId}`;

  if (operation.isError) {
    return (
      <ErrorState error={operation.error} onRetry={() => void operation.refetch()} />
    );
  }
  const data = operation.data;
  if (!data || isOperationActive(data.status)) {
    return (
      <section aria-label="Importing" aria-busy="true" className="space-y-3">
        <h2 className="text-lg font-semibold">Importing…</h2>
        {data?.progress ? (
          <OperationProgressBar progress={data.progress} label="Import progress" />
        ) : (
          <Skeleton className="h-2 w-48" />
        )}
        <p className="text-sm text-muted-foreground">
          You can leave this page; the import continues and shows up in{' '}
          <Link className="underline" to={operationsLink}>
            Operations
          </Link>
          .
        </p>
      </section>
    );
  }

  if (data.status === 'SUCCEEDED') {
    const stats = importStatsSchema.safeParse(data.output);
    return (
      <section aria-label="Import finished" className="space-y-4">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <CheckCircle2 className="h-5 w-5 text-emerald-600" aria-hidden /> Import
          finished
        </h2>
        {stats.success && (
          <p className="text-sm">
            {stats.data.added} added, {stats.data.changed} updated, {stats.data.removed}{' '}
            removed, {stats.data.reappeared} restored, {stats.data.unchanged} unchanged
            {stats.data.excluded > 0 ? ` (${stats.data.excluded} left out)` : ''}.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button asChild>
            <Link to={`/projects/${slug}/tools`}>Review tools</Link>
          </Button>
          <Button variant="outline" onClick={onRestart}>
            Import another spec
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section aria-label="Import failed" className="space-y-4">
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <XCircle className="h-5 w-5 text-destructive" aria-hidden /> The import didn’t
        finish
      </h2>
      <p role="alert" className="text-sm">
        {data.errorMessage ?? 'It was cancelled.'}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={onRestart}>Run the preview again</Button>
        <Button variant="outline" asChild>
          <Link to={operationsLink}>Open in Operations</Link>
        </Button>
      </div>
    </section>
  );
}
