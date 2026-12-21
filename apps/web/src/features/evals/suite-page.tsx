import type { EvalRun } from '@specagentify/shared';
import { ArrowLeft, Pencil, Play, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { type Column, DataTable } from '@/components/data-table';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useProjectSlug } from '@/features/projects/project-layout';
import { describeError } from '@/lib/error-actions';
import { formatDateTime } from '@/lib/format';
import {
  isRunActive,
  useDeleteSuite,
  useEvalOverview,
  useEvalRuns,
  useEvalSuite,
} from './api';
import { EvalsUnavailable } from './evals-page';
import { countOf } from './labels';
import { RunDialog } from './run-dialog';
import { RunStatus, runSettings } from './run-status';

/** A suite's runs: start one, open one, compare two. */
export function EvalSuitePage() {
  const slug = useProjectSlug();
  const suiteId = useParams().suiteId!;
  const navigate = useNavigate();
  const base = `/projects/${slug}/evals`;
  const overview = useEvalOverview(slug);
  const suite = useEvalSuite(slug, suiteId);
  const runs = useEvalRuns(slug, suiteId);
  const remove = useDeleteSuite(slug);
  const [starting, setStarting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);

  const error = overview.error ?? suite.error ?? runs.error;
  if (error) {
    return (
      <ErrorState
        error={error}
        onRetry={() => {
          void overview.refetch();
          void suite.refetch();
          void runs.refetch();
        }}
      />
    );
  }
  if (!overview.data || !suite.data) {
    return <Skeleton className="h-64 w-full" aria-label="Loading suite" />;
  }
  const { tasks, name } = suite.data;
  const usable = overview.data.configured && overview.data.enabled;
  const busy = runs.data?.some(isRunActive) ?? false;

  /** The two latest picks, older run first. */
  const pair = (runs.data ?? []).filter((run) => chosen.includes(run.id)).reverse();
  const toggle = (id: string, on: boolean) =>
    setChosen((current) =>
      on ? [...current, id].slice(-2) : current.filter((other) => other !== id),
    );

  const confirmDelete = async () => {
    try {
      await remove.mutateAsync(suiteId);
      toast.success(`Deleted ${name}`);
      void navigate(base);
    } catch (failure) {
      setDeleting(false);
      const described = describeError(failure);
      toast.error(described.title, { description: described.description });
    }
  };

  const columns: Column<EvalRun>[] = [
    {
      id: 'compare',
      header: <span className="sr-only">Compare</span>,
      className: 'w-10',
      cell: (run) =>
        run.metrics && (
          <input
            type="checkbox"
            className="size-4"
            aria-label={`Compare the run of ${formatDateTime(run.createdAt)}`}
            checked={chosen.includes(run.id)}
            onChange={(e) => toggle(run.id, e.target.checked)}
          />
        ),
    },
    {
      id: 'when',
      header: 'Run',
      className: 'whitespace-nowrap',
      cell: (run) => (
        <Link to={`${base}/runs/${run.id}`} className="font-medium hover:underline">
          <time dateTime={run.createdAt}>{formatDateTime(run.createdAt)}</time>
        </Link>
      ),
    },
    {
      id: 'score',
      header: 'Passed',
      cell: (run) => <RunStatus run={run} />,
    },
    {
      id: 'settings',
      header: 'With',
      hideOnMobile: true,
      cell: (run) => (
        <span className="text-xs text-muted-foreground">{runSettings(run)}</span>
      ),
    },
  ];

  const runButton = (
    <Can permission="tools:write">
      <Button
        disabled={!usable || tasks.length === 0 || busy}
        onClick={() => setStarting(true)}
      >
        <Play aria-hidden /> Run
      </Button>
    </Can>
  );

  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" asChild>
        <Link to={base}>
          <ArrowLeft aria-hidden /> Evaluations
        </Link>
      </Button>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{name}</h2>
          <p className="text-sm text-muted-foreground">
            {tasks.length === 0
              ? 'No tasks yet. Add one to run this suite.'
              : countOf(tasks.length, 'task')}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" asChild>
            <Link to="edit">
              <Pencil aria-hidden /> Tasks
            </Link>
          </Button>
          <Can permission="tools:write">
            <Button variant="outline" onClick={() => setDeleting(true)}>
              <Trash2 aria-hidden /> Delete
            </Button>
          </Can>
          {runButton}
        </div>
      </div>
      <EvalsUnavailable overview={overview.data} />
      <DataTable
        label="Runs"
        columns={columns}
        rows={runs.data}
        getRowId={(run) => run.id}
        loading={runs.isPending}
        empty={
          <EmptyState
            icon={Play}
            title="Not run yet"
            description="The first run shows where an agent goes wrong. Later ones show whether a change helped."
          />
        }
        footer={
          (runs.data?.filter((run) => run.metrics).length ?? 0) > 1 && (
            <div className="flex flex-wrap items-center gap-3">
              {pair.length === 2 ? (
                <Button size="sm" variant="outline" asChild>
                  <Link
                    to={`${base}/compare?before=${pair[0]!.id}&after=${pair[1]!.id}`}
                  >
                    Compare these two
                  </Link>
                </Button>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Tick two finished runs to compare them.
                </p>
              )}
            </div>
          )
        }
      />
      {/* Mounted per opening: live calls are chosen anew every time. */}
      {starting && (
        <RunDialog
          slug={slug}
          suiteId={suiteId}
          overview={overview.data}
          onClose={() => setStarting(false)}
        />
      )}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${name}?`}
        description="Its tasks and all its runs are deleted. This can’t be undone."
        confirmLabel="Delete suite"
        destructive
        pending={remove.isPending}
        onConfirm={confirmDelete}
      />
    </div>
  );
}
