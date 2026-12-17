import {
  compareEvalRuns,
  type EvalComparison,
  type EvalMetrics,
  type EvalTaskChange,
} from '@specagentify/shared';
import { ArrowLeft } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { type Column, DataTable } from '@/components/data-table';
import { ErrorState } from '@/components/error-state';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useProjectSlug } from '@/features/projects/project-layout';
import { formatDateTime } from '@/lib/format';
import { useEvalRun } from './api';
import { changeLabels, countOf, problemMetrics } from './labels';
import { ResultBadge } from './run-page';
import { runSettings } from './run-status';

type MetricRow = {
  key: keyof EvalMetrics;
  label: string;
  before: number;
  after: number;
  /** Undefined: neither direction is better. */
  better?: 'more' | 'fewer';
};

const changeVariants: Record<
  EvalTaskChange,
  'success' | 'destructive' | 'outline' | 'secondary'
> = {
  FIXED: 'success',
  BROKEN: 'destructive',
  SAME: 'outline',
  EDITED: 'secondary',
  ADDED: 'secondary',
  REMOVED: 'secondary',
};
const changeOrder: EvalTaskChange[] = [
  'BROKEN',
  'FIXED',
  'EDITED',
  'ADDED',
  'REMOVED',
  'SAME',
];

function Change({ row: { before, after, better } }: { row: MetricRow }) {
  if (before === after) return <span className="text-muted-foreground">Same</span>;
  const diff = `${after > before ? '+' : '−'}${Math.abs(after - before)}`;
  if (!better) return <span className="tabular-nums">{diff}</span>;
  const improved = after > before === (better === 'more');
  return (
    <span className="tabular-nums">
      {diff}{' '}
      <Badge variant={improved ? 'success' : 'destructive'}>
        {improved ? 'Better' : 'Worse'}
      </Badge>
    </span>
  );
}

const metricColumns: Column<MetricRow>[] = [
  { id: 'label', header: 'Measure', cell: ({ label }) => label },
  { id: 'before', header: 'Before', cell: ({ before }) => before },
  { id: 'after', header: 'After', cell: ({ after }) => after },
  { id: 'change', header: 'Change', cell: (row) => <Change row={row} /> },
];

const taskColumns: Column<EvalComparison['tasks'][number]>[] = [
  {
    id: 'task',
    header: 'Task',
    cell: ({ task }) => <span className="break-words">{task.prompt}</span>,
  },
  {
    id: 'before',
    header: 'Before',
    cell: ({ before }) => <ResultBadge result={before} />,
  },
  { id: 'after', header: 'After', cell: ({ after }) => <ResultBadge result={after} /> },
  {
    id: 'change',
    header: 'Change',
    className: 'whitespace-nowrap',
    cell: ({ change }) => (
      <Badge variant={changeVariants[change]}>{changeLabels[change]}</Badge>
    ),
  },
];

/** `/evals/compare?before=…&after=…`: did a change help? */
export function EvalComparePage() {
  const slug = useProjectSlug();
  const [params] = useSearchParams();
  const before = useEvalRun(slug, params.get('before') ?? '');
  const after = useEvalRun(slug, params.get('after') ?? '');
  const error = before.error ?? after.error;
  if (error) {
    return (
      <ErrorState
        error={error}
        onRetry={() => {
          void before.refetch();
          void after.refetch();
        }}
      />
    );
  }
  if (!before.data || !after.data) {
    return <Skeleton className="h-64 w-full" aria-label="Loading comparison" />;
  }
  const a = before.data;
  const b = after.data;
  const back = (
    <Button variant="ghost" size="sm" asChild>
      <Link to={`/projects/${slug}/evals/${b.suiteId}`}>
        <ArrowLeft aria-hidden /> {b.suiteName}
      </Link>
    </Button>
  );
  if (!a.metrics || !b.metrics) {
    return (
      <div className="space-y-4">
        {back}
        <p className="text-sm">Only finished runs can be compared.</p>
      </div>
    );
  }
  const result = compareEvalRuns(a, b);
  const row = (
    key: keyof EvalMetrics,
    label: string,
    better?: MetricRow['better'],
  ): MetricRow => ({
    key,
    label,
    before: result.before[key],
    after: result.after[key],
    ...(better ? { better } : {}),
  });
  const rows = [
    row('tasksPassed', 'Tasks passed', 'more'),
    ...problemMetrics.map(({ key, label }) => row(key, label, 'fewer')),
    row('toolCallsTotal', 'Tool calls'),
  ];
  const tasks = [...result.tasks].sort(
    (x, y) => changeOrder.indexOf(x.change) - changeOrder.indexOf(y.change),
  );
  const notes = [
    a.fingerprint === b.fingerprint &&
      'The agent saw exactly the same tools in both runs, so any difference is chance or the model. Hints, examples and “when not to use it” are not part of what it reads.',
    a.model !== b.model && 'The two runs used different models.',
    (a.toolsetName ?? null) !== (b.toolsetName ?? null) &&
      'The two runs used different toolsets.',
    a.live !== b.live && 'One of the runs called your API for real.',
  ].filter((note) => note !== false);

  return (
    <div className="space-y-6">
      {back}
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">Compare two runs</h2>
        <dl className="text-sm text-muted-foreground">
          {[['Before', a] as const, ['After', b] as const].map(([label, run]) => (
            <div key={label} className="flex flex-wrap gap-x-2">
              <dt>{label}:</dt>
              <dd>
                <Link to={`../runs/${run.id}`} relative="path" className="underline">
                  {formatDateTime(run.createdAt)}
                </Link>{' '}
                ({runSettings(run)})
              </dd>
            </div>
          ))}
        </dl>
      </div>
      {notes.length > 0 && (
        <ul className="space-y-1 rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      <section className="space-y-2">
        <h3 className="font-semibold">
          {countOf(result.comparable, 'task')} in common
        </h3>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Only tasks that are the same in both runs are counted. Models don’t always
          answer the same way, so one task more or less can be chance. Run again when
          it’s close.
        </p>
        <DataTable
          label="Measures compared"
          columns={metricColumns}
          rows={rows}
          getRowId={({ key }) => key}
        />
      </section>
      <section className="space-y-2">
        <h3 className="font-semibold">Tasks</h3>
        <DataTable
          label="Tasks compared"
          columns={taskColumns}
          rows={tasks}
          getRowId={({ task }) => task.id}
        />
      </section>
    </div>
  );
}
