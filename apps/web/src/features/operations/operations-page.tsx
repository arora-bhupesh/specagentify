import {
  type Operation,
  operationStatuses,
  operationStatusLabels,
  type OperationStatus,
  operationTypeLabels,
  operationTypes,
  type OperationType,
} from '@specagentify/shared';
import { Filter, ListChecks } from 'lucide-react';
import { useId } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Can } from '@/components/can';
import { type Column, DataTable } from '@/components/data-table';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { formatDuration, formatRelative } from '@/lib/format';
import { cn } from '@/lib/utils';
import { type OperationFilters, useOperations } from './api';
import { OperationDetailDialog } from './operation-detail-dialog';
import { OperationProgressBar, OperationStatusBadge } from './operation-status';

/** Opens the detail dialog; kept in the URL so it can be shared and closed with Back. */
export const OPERATION_PARAM = 'op';

const selectClass =
  'h-9 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function parseFilters(params: URLSearchParams): OperationFilters {
  const type = params.get('type');
  const status = params.get('status');
  return {
    type: (operationTypes as readonly string[]).includes(type ?? '')
      ? (type as OperationType)
      : undefined,
    status: (operationStatuses as readonly string[]).includes(status ?? '')
      ? (status as OperationStatus)
      : undefined,
    deadLettered: params.get('view') === 'dead-lettered' || undefined,
  };
}

export function OperationsPage() {
  const [params, setParams] = useSearchParams();
  const filters = parseFilters(params);
  const filtered = Boolean(filters.type || filters.status || filters.deadLettered);
  const operations = useOperations(filters);
  const rows = operations.data?.pages.flatMap((page) => page.items);
  const typeId = useId();
  const statusId = useId();

  const update = (changes: Record<string, string | null>) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        for (const [key, value] of Object.entries(changes)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace: true },
    );

  const columns: Column<Operation>[] = [
    {
      id: 'operation',
      header: 'Operation',
      cell: (operation) => (
        <div className="min-w-0">
          <Link
            to={{ search: withParam(params, OPERATION_PARAM, operation.id) }}
            className="font-medium hover:underline focus-visible:underline focus-visible:outline-none"
          >
            {operationTypeLabels[operation.type]}
          </Link>
          {operation.summary && (
            <div className="truncate text-xs text-muted-foreground">
              {operation.summary}
            </div>
          )}
        </div>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      cell: (operation) => (
        <div className="space-y-1">
          <OperationStatusBadge operation={operation} />
          {operation.status === 'RUNNING' && operation.progress && (
            <OperationProgressBar
              progress={operation.progress}
              label={`${operationTypeLabels[operation.type]} progress`}
            />
          )}
        </div>
      ),
    },
    {
      id: 'project',
      header: 'Project',
      hideOnMobile: true,
      cell: (operation) =>
        operation.projectSlug ? (
          <Link
            to={`/projects/${operation.projectSlug}`}
            className="font-mono text-xs hover:underline"
          >
            {operation.projectSlug}
          </Link>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
    {
      id: 'queued',
      header: 'Queued',
      hideOnMobile: true,
      className: 'whitespace-nowrap',
      cell: (operation) => (
        <time dateTime={operation.queuedAt} className="text-muted-foreground">
          {formatRelative(operation.queuedAt)}
        </time>
      ),
    },
    {
      id: 'duration',
      header: 'Duration',
      hideOnMobile: true,
      className: 'whitespace-nowrap tabular-nums',
      cell: (operation) =>
        operation.durationMs === null ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          formatDuration(operation.durationMs)
        ),
    },
  ];

  const selected = params.get(OPERATION_PARAM);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Operations"
        description="Background work such as imports and enrichment. Follow it live and retry what failed."
      />

      <div className="flex flex-wrap items-end gap-3">
        <div
          role="group"
          aria-label="View"
          className="inline-flex rounded-md border p-0.5"
        >
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={!filters.deadLettered}
            className={cn(!filters.deadLettered && 'bg-secondary')}
            onClick={() => update({ view: null })}
          >
            All
          </Button>
          <Can permission="operations:manage">
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={Boolean(filters.deadLettered)}
              className={cn(filters.deadLettered && 'bg-secondary')}
              onClick={() => update({ view: 'dead-lettered' })}
            >
              Out of retries
            </Button>
          </Can>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={typeId} className="text-xs font-medium text-muted-foreground">
            Type
          </label>
          <select
            id={typeId}
            className={selectClass}
            value={filters.type ?? ''}
            onChange={(event) => update({ type: event.target.value || null })}
          >
            <option value="">All types</option>
            {operationTypes.map((type) => (
              <option key={type} value={type}>
                {operationTypeLabels[type]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label
            htmlFor={statusId}
            className="text-xs font-medium text-muted-foreground"
          >
            Status
          </label>
          <select
            id={statusId}
            className={selectClass}
            value={filters.status ?? ''}
            onChange={(event) => update({ status: event.target.value || null })}
          >
            <option value="">All statuses</option>
            {operationStatuses.map((status) => (
              <option key={status} value={status}>
                {operationStatusLabels[status]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {operations.isError ? (
        <ErrorState
          error={operations.error}
          onRetry={() => void operations.refetch()}
        />
      ) : (
        <DataTable
          label="Operations"
          columns={columns}
          rows={rows}
          getRowId={(operation) => operation.id}
          loading={operations.isPending}
          empty={
            filtered ? (
              <EmptyState
                icon={Filter}
                title="No matching operations"
                description="Nothing matches these filters."
                action={
                  <Button
                    variant="outline"
                    onClick={() => update({ type: null, status: null, view: null })}
                  >
                    Clear filters
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon={ListChecks}
                title="No background work yet"
                description="Imports and enrichment run in the background. They show up here with their progress, and you can retry any that fail."
                action={
                  <Button variant="outline" asChild>
                    <Link to="/projects">Go to projects</Link>
                  </Button>
                }
              />
            )
          }
          footer={
            operations.hasNextPage ? (
              <Button
                variant="ghost"
                className="w-full"
                disabled={operations.isFetchingNextPage}
                onClick={() => void operations.fetchNextPage()}
              >
                {operations.isFetchingNextPage ? 'Loading…' : 'Load more'}
              </Button>
            ) : undefined
          }
        />
      )}

      <OperationDetailDialog
        id={selected}
        onClose={() => update({ [OPERATION_PARAM]: null })}
      />
    </div>
  );
}

function withParam(params: URLSearchParams, key: string, value: string): string {
  const next = new URLSearchParams(params);
  next.set(key, value);
  return `?${next.toString()}`;
}
