import { type EvalOverview, MAX_EVAL_SUITES } from '@specagentify/shared';
import { FlaskConical, Plus, Sparkles } from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { type Column, DataTable } from '@/components/data-table';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';
import { useProjectSlug } from '@/features/projects/project-layout';
import { describeError } from '@/lib/error-actions';
import { formatRelative } from '@/lib/format';
import { useEvalOverview, useLatestEvalJob, useWriteStarterTasks } from './api';
import { countOf } from './labels';
import { RunStatus, runSettings } from './run-status';

type SuiteRow = EvalOverview['suites'][number];

const columns: Column<SuiteRow>[] = [
  {
    id: 'name',
    header: 'Suite',
    cell: (suite) => (
      <div>
        <Link to={suite.id} className="font-medium hover:underline">
          {suite.name}
        </Link>
        <p className="text-xs text-muted-foreground">
          {countOf(suite.taskCount, 'task')}
        </p>
      </div>
    ),
  },
  {
    id: 'score',
    header: 'Last run',
    cell: ({ lastRun }) =>
      lastRun ? (
        <Link to={`runs/${lastRun.id}`} className="hover:underline">
          <RunStatus run={lastRun} />
        </Link>
      ) : (
        <span className="text-muted-foreground">Not run yet</span>
      ),
  },
  {
    id: 'settings',
    header: 'With',
    hideOnMobile: true,
    cell: ({ lastRun }) => (
      <span className="text-xs text-muted-foreground">
        {lastRun && runSettings(lastRun)}
      </span>
    ),
  },
  {
    id: 'when',
    header: 'When',
    hideOnMobile: true,
    className: 'whitespace-nowrap text-muted-foreground',
    cell: ({ lastRun }) =>
      lastRun && (
        <time dateTime={lastRun.createdAt}>{formatRelative(lastRun.createdAt)}</time>
      ),
  },
];

/** Project tab: how well an agent uses these tools (S17). */
export function EvalsPage() {
  const slug = useProjectSlug();
  const overview = useEvalOverview(slug);
  const job = useLatestEvalJob(slug);
  const starter = useWriteStarterTasks(slug);

  if (overview.isError) {
    return (
      <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
    );
  }
  const suites = overview.data?.suites;
  const usable = Boolean(overview.data?.configured && overview.data.enabled);
  const full = (suites?.length ?? 0) >= MAX_EVAL_SUITES;

  const write = async () => {
    try {
      await starter.mutateAsync();
      toast.success('Writing tasks from your tools', {
        description: 'They show up here as “Starter tasks”.',
      });
    } catch (error) {
      const described = describeError(error);
      toast.error(described.title, { description: described.description });
    }
  };

  const actions = (
    <div className="flex flex-wrap gap-2">
      {usable && (
        <Can permission="tools:write">
          <Button
            variant="outline"
            disabled={job.active || starter.isPending || full}
            onClick={() => void write()}
          >
            <Sparkles aria-hidden /> Write tasks with AI
          </Button>
        </Can>
      )}
      {full ? (
        <p className="self-center text-sm text-muted-foreground">
          {MAX_EVAL_SUITES} suites is the most a project can have.
        </p>
      ) : (
        <Can permission="tools:write">
          <Button asChild>
            <Link to="new">
              <Plus aria-hidden /> New suite
            </Link>
          </Button>
        </Can>
      )}
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">Evaluations</h2>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Give an AI agent realistic requests and see whether it picks the right tool
            and fills in the right arguments. Run the same suite before and after a
            change to see if it helped.
          </p>
        </div>
        {suites?.length ? actions : null}
      </div>
      {overview.data && <EvalsUnavailable overview={overview.data} />}
      {job.active && (
        <p role="status" className="text-sm text-muted-foreground">
          {job.latest?.summary ?? 'Evaluation'} is in progress.{' '}
          <Link to="/operations" className="underline">
            See or cancel it in Operations
          </Link>
        </p>
      )}
      {job.latest?.status === 'FAILED' && (
        <p className="text-sm text-destructive">
          {job.latest.summary ?? 'The last evaluation'} failed:{' '}
          {job.latest.errorMessage ?? 'unknown error'}
        </p>
      )}
      <DataTable
        label="Evaluation suites"
        columns={columns}
        rows={suites}
        getRowId={(suite) => suite.id}
        loading={overview.isPending}
        empty={
          <EmptyState
            icon={FlaskConical}
            title="No suites yet"
            description="A suite is a list of requests with the tool you’d expect for each, e.g. “Show order 9182”."
            action={actions}
          />
        }
      />
    </div>
  );
}

/** Why nothing can run, and who can change it. */
export function EvalsUnavailable({ overview }: { overview: EvalOverview }) {
  if (overview.configured && overview.enabled) return null;
  return (
    <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
      {overview.configured ? (
        <>
          AI is off for this workspace, so suites can be written but not run. An owner
          can turn it on in{' '}
          <Link to="/settings" className="underline">
            workspace settings
          </Link>
          .
        </>
      ) : (
        'This server has no AI provider, so suites can be written but not run. Whoever runs the server can add one.'
      )}
    </p>
  );
}
