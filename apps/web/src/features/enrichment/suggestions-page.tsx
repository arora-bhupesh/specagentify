import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Can } from '@/components/can';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useProjectSlug } from '@/features/projects/project-layout';
import { useEnrichmentStatus, useLatestRun } from './api';
import { RunDialog } from './run-dialog';
import { RunProgress } from './run-progress';
import { SuggestionList } from './suggestion-list';

const views = [
  { status: 'PENDING', label: 'To review' },
  { status: 'ACCEPTED', label: 'Accepted' },
] as const;

export function SuggestionsPage() {
  const slug = useProjectSlug();
  const ai = useEnrichmentStatus(slug);
  const { latest, active } = useLatestRun(slug);
  const [view, setView] = useState<(typeof views)[number]['status']>('PENDING');
  const [running, setRunning] = useState(false);

  if (ai.isError) {
    return <ErrorState error={ai.error} onRetry={() => void ai.refetch()} />;
  }
  if (ai.isPending) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="Loading suggestions">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  const { budget, configured, pending } = ai.data;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">AI suggestions</h2>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Better descriptions and examples help agents pick and call your tools.
            Nothing you wrote is ever replaced.
          </p>
          {ai.usable && (
            <p className="text-xs text-muted-foreground">
              {budget.used.toLocaleString()} of {budget.limit.toLocaleString()} AI
              tokens used by this workspace this month
            </p>
          )}
        </div>
        {ai.usable && (
          <Can permission="tools:write">
            <Button disabled={active} onClick={() => setRunning(true)}>
              <Sparkles aria-hidden /> Suggest improvements
            </Button>
          </Can>
        )}
      </div>

      {!ai.usable && (
        <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
          {configured ? (
            <>
              AI suggestions are off for this workspace. An owner can turn them on in{' '}
              <Link to="/settings" className="underline">
                workspace settings
              </Link>
              .
            </>
          ) : (
            'This server has no AI provider, so it can’t make suggestions. Whoever runs the server can add one.'
          )}
        </p>
      )}
      <RunProgress run={latest} />

      <div role="group" aria-label="Show" className="flex gap-1">
        {views.map(({ status, label }) => (
          <Button
            key={status}
            size="sm"
            variant={view === status ? 'secondary' : 'ghost'}
            aria-pressed={view === status}
            onClick={() => setView(status)}
          >
            {label}
            {status === 'PENDING' && pending > 0 && ` (${pending})`}
          </Button>
        ))}
      </div>

      <SuggestionList
        key={view}
        slug={slug}
        status={view}
        empty={
          <EmptyState
            icon={Sparkles}
            title={view === 'PENDING' ? 'Nothing to review' : 'Nothing accepted yet'}
            description={
              view === 'PENDING'
                ? 'New suggestions show up here after an import or when you ask for them.'
                : 'Suggestions you accept are listed here, and you can undo them.'
            }
          />
        }
      />
      <RunDialog slug={slug} open={running} onOpenChange={setRunning} />
    </div>
  );
}
