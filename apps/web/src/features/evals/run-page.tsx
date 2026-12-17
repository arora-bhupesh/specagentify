import {
  type EvalCall,
  type EvalRunDetail,
  type EvalTask,
  type EvalTaskResult,
  type EvalToolStats,
  toolBreakdown,
} from '@specagentify/shared';
import { ArrowLeft } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { type Column, DataTable } from '@/components/data-table';
import { ErrorState } from '@/components/error-state';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useProjectSlug } from '@/features/projects/project-layout';
import { formatDateTime } from '@/lib/format';
import { isRunActive, useEvalRun } from './api';
import {
  expectationLabels,
  failureLabels,
  outcomeLabels,
  passRate,
  problemMetrics,
} from './labels';
import { RunStatus, runSettings } from './run-status';

const toolColumns: Column<EvalToolStats>[] = [
  { id: 'tool', header: 'Tool', cell: ({ tool }) => <code>{tool}</code> },
  { id: 'calls', header: 'Calls', cell: ({ calls }) => calls },
  {
    id: 'args',
    header: 'Bad arguments',
    cell: ({ badArguments }) => badArguments,
  },
  { id: 'errors', header: 'Errors', cell: ({ errors }) => errors },
];

/** One run: the score, what went wrong, and every task. */
export function EvalRunPage() {
  const slug = useProjectSlug();
  const runId = useParams().runId!;
  const query = useEvalRun(slug, runId);
  if (query.isError) {
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  }
  if (!query.data) {
    return <Skeleton className="h-64 w-full" aria-label="Loading run" />;
  }
  const run = query.data;
  const results = new Map(run.results.map((result) => [result.taskId, result]));
  // What needs attention first.
  const rank = (task: EvalTask) => {
    const result = results.get(task.id);
    return !result ? 2 : result.passed ? 1 : 0;
  };
  const tasks = [...run.tasks].sort((a, b) => rank(a) - rank(b));

  return (
    <div className="space-y-6">
      <Button variant="ghost" size="sm" asChild>
        <Link to={`/projects/${slug}/evals/${run.suiteId}`}>
          <ArrowLeft aria-hidden /> {run.suiteName}
        </Link>
      </Button>
      <div>
        <h2 className="text-lg font-semibold">
          Run of {formatDateTime(run.createdAt)}
        </h2>
        <p className="text-sm text-muted-foreground">
          {runSettings(run)}
          {run.toolCount !== null && ` · ${run.toolCount} tools`}
        </p>
      </div>
      <Summary run={run} />
      {run.metrics && run.metrics.toolCallsTotal > 0 && (
        <section className="space-y-2">
          <h3 className="font-semibold">By tool</h3>
          <DataTable
            label="Calls by tool"
            columns={toolColumns}
            rows={toolBreakdown(run.results)}
            getRowId={({ tool }) => tool}
          />
        </section>
      )}
      <section className="space-y-2">
        <h3 className="font-semibold">Tasks</h3>
        {run.live && (
          <p className="text-xs text-muted-foreground">
            This run called your API for real, so argument values and answers weren’t
            stored.
          </p>
        )}
        <ul className="divide-y rounded-lg border">
          {tasks.map((task) => (
            <TaskRow key={task.id} task={task} result={results.get(task.id)} />
          ))}
        </ul>
      </section>
    </div>
  );
}

function Summary({ run }: { run: EvalRunDetail }) {
  const { metrics } = run;
  if (!metrics) {
    return (
      <div role="status" className="space-y-2 text-sm">
        <RunStatus run={run} />
        {run.status === 'FAILED' && (
          <p className="text-destructive">
            {run.error ?? 'It stopped before it was finished.'}
          </p>
        )}
        {isRunActive(run) && (
          <Link to="/operations" className="text-muted-foreground underline">
            Cancel it in Operations
          </Link>
        )}
      </div>
    );
  }
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      <div className="rounded-lg border p-3">
        <dt className="text-sm text-muted-foreground">Tasks passed</dt>
        <dd className="text-2xl font-semibold tabular-nums">{passRate(metrics)}</dd>
        <dd className="text-xs text-muted-foreground">
          {metrics.tasksPassed} of {metrics.tasksTotal}
        </dd>
      </div>
      {problemMetrics.map(({ key, label, hint }) => (
        <div key={key} className="rounded-lg border p-3">
          <dt className="text-sm text-muted-foreground">{label}</dt>
          <dd className="text-2xl font-semibold tabular-nums">{metrics[key]}</dd>
          <dd className="text-xs text-muted-foreground">{hint}</dd>
        </div>
      ))}
    </dl>
  );
}

function TaskRow({
  task,
  result,
}: {
  task: EvalTask;
  result: EvalTaskResult | undefined;
}) {
  return (
    <li className="space-y-2 px-4 py-3 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="break-words font-medium">{task.prompt}</p>
          <p className="text-xs text-muted-foreground">
            Expected: {expectationLabels[task.expectation].toLowerCase()}
          </p>
        </div>
        <ResultBadge result={result} />
      </div>
      {result?.failures.map((failure) => (
        <p key={failure}>{failureLabels[failure]}</p>
      ))}
      {result && result.calls.length > 0 && (
        <details>
          <summary className="cursor-pointer text-muted-foreground">
            {result.calls.length === 1 ? '1 call' : `${result.calls.length} calls`}
          </summary>
          <ol className="mt-2 space-y-2">
            {result.calls.map((call, index) => (
              <CallItem key={index} call={call} />
            ))}
          </ol>
        </details>
      )}
      {result?.answer && (
        <blockquote className="whitespace-pre-wrap break-words border-l-2 pl-3 text-muted-foreground">
          {result.answer}
        </blockquote>
      )}
    </li>
  );
}

export function ResultBadge({ result }: { result: EvalTaskResult | null | undefined }) {
  if (!result) return <Badge variant="outline">Not run</Badge>;
  return result.passed ? (
    <Badge variant="success">Passed</Badge>
  ) : (
    <Badge variant="destructive">Failed</Badge>
  );
}

function CallItem({ call }: { call: EvalCall }) {
  const notes = [
    call.detail,
    call.redundant && 'Same call as before',
    call.broad && 'No filter',
  ].filter(Boolean);
  return (
    <li className="rounded-md border p-2">
      <div className="flex flex-wrap items-center gap-2">
        <code className="break-all text-xs font-medium">{call.tool}</code>
        <Badge variant={call.outcome === 'OK' ? 'outline' : 'warning'}>
          {outcomeLabels[call.outcome]}
        </Badge>
      </div>
      <pre className="mt-1 overflow-x-auto text-xs text-muted-foreground">
        {typeof call.args === 'string' ? call.args : JSON.stringify(call.args)}
      </pre>
      {notes.length > 0 && <p className="mt-1 text-xs">{notes.join(' · ')}</p>}
    </li>
  );
}
