import {
  type EnrichmentProposalView,
  MAX_PROPOSAL_DECISIONS,
  type ProposalValue,
} from '@specagentify/shared';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { ErrorState } from '@/components/error-state';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { describeError } from '@/lib/error-actions';
import { useDecideProposals, useProposals } from './api';
import { byField, fieldLabel, isSafe, whyLabel } from './labels';

type Decision = 'accept' | 'reject';

/** Suggestions grouped by tool, with before and after, and the decisions. */
export function SuggestionList({
  slug,
  status,
  toolId,
  empty,
}: {
  slug: string;
  status: 'PENDING' | 'ACCEPTED';
  /** Only this tool's suggestions, without tool headings. */
  toolId?: string;
  empty: ReactNode;
}) {
  const proposals = useProposals(slug, status, toolId);
  const decide = useDecideProposals(slug);

  if (proposals.isError) {
    return (
      <ErrorState error={proposals.error} onRetry={() => void proposals.refetch()} />
    );
  }
  if (proposals.isPending) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="Loading suggestions">
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-28 w-full" />
      </div>
    );
  }
  const items = proposals.data.pages.flatMap((page) => page.items);
  if (items.length === 0) return empty;

  const groups = new Map<string, EnrichmentProposalView[]>();
  for (const item of items) {
    groups.set(item.toolId, [...(groups.get(item.toolId) ?? []), item]);
  }
  const safe = items.filter(isSafe).slice(0, MAX_PROPOSAL_DECISIONS);

  const submit = async (ids: string[], decision: Decision) => {
    try {
      const result = await decide.mutateAsync({ ids, decision });
      const done = result.accepted + result.rejected;
      const verb =
        status === 'ACCEPTED'
          ? 'undone'
          : decision === 'accept'
            ? 'accepted'
            : 'rejected';
      if (done > 0) toast.success(`${done} suggestion${done === 1 ? '' : 's'} ${verb}`);
      if (result.stale > 0) {
        toast.info(`${result.stale} no longer applied`, {
          description: 'The tool changed after the suggestion was made.',
        });
      }
    } catch (error) {
      const described = describeError(error);
      toast.error(described.title, { description: described.description });
    }
  };

  return (
    <div className="space-y-4">
      {status === 'PENDING' && !toolId && safe.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/40 p-3 text-sm">
          <p>
            {safe.length} of these only fill{safe.length === 1 ? 's' : ''} in a missing
            argument description.
          </p>
          <Can permission="tools:write">
            <Button
              size="sm"
              disabled={decide.isPending}
              onClick={() =>
                void submit(
                  safe.map((item) => item.id),
                  'accept',
                )
              }
            >
              Accept all safe
            </Button>
          </Can>
        </div>
      )}
      {[...groups.values()].map((group) => {
        const { toolId: id, toolName } = group[0]!;
        const ids = group.map((item) => item.id);
        return (
          <section
            key={id}
            aria-label={`Suggestions for ${toolName}`}
            className="rounded-lg border"
          >
            {!toolId && (
              <header className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-4 py-2">
                <h3 className="min-w-0">
                  <Link
                    to={`/projects/${slug}/tools/${id}`}
                    className="break-all font-mono text-sm font-medium hover:underline"
                  >
                    {toolName}
                  </Link>
                </h3>
                {status === 'PENDING' && group.length > 1 && (
                  <DecisionButtons
                    what={`all for ${toolName}`}
                    labels={['Accept all', 'Reject all']}
                    disabled={decide.isPending}
                    onDecide={(decision) => void submit(ids, decision)}
                  />
                )}
              </header>
            )}
            <ul className="divide-y">
              {group.sort(byField).map((item) => (
                <li key={item.id} className="space-y-3 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 text-sm">
                      <p className="flex flex-wrap items-center gap-2 font-medium">
                        {fieldLabel(item.field)}
                        {item.scoreGain > 0 && (
                          <Badge variant="success">+{item.scoreGain} quality</Badge>
                        )}
                      </p>
                      <p className="text-xs text-muted-foreground">{whyLabel(item)}</p>
                    </div>
                    {status === 'PENDING' ? (
                      <DecisionButtons
                        what={`${fieldLabel(item.field)} for ${toolName}`}
                        labels={['Accept', 'Reject']}
                        disabled={decide.isPending}
                        onDecide={(decision) => void submit([item.id], decision)}
                      />
                    ) : (
                      <Can permission="tools:write">
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={`Undo ${fieldLabel(item.field)} for ${toolName}`}
                          disabled={decide.isPending}
                          onClick={() => void submit([item.id], 'reject')}
                        >
                          Undo
                        </Button>
                      </Can>
                    )}
                  </div>
                  <dl className="grid gap-3 text-sm md:grid-cols-2">
                    <div className="min-w-0 rounded-md border p-3">
                      <dt className="mb-1 text-xs font-medium text-muted-foreground">
                        Before
                      </dt>
                      <dd className="text-muted-foreground">
                        {item.before === null ? (
                          <em>Nothing</em>
                        ) : (
                          <Value value={item.before} />
                        )}
                      </dd>
                    </div>
                    <div className="min-w-0 rounded-md border border-emerald-300 p-3 dark:border-emerald-800">
                      <dt className="mb-1 text-xs font-medium text-muted-foreground">
                        {status === 'PENDING' ? 'Suggested' : 'Accepted'}
                      </dt>
                      <dd>
                        <Value value={item.after} />
                      </dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {proposals.hasNextPage && (
        <Button
          variant="ghost"
          className="w-full"
          disabled={proposals.isFetchingNextPage}
          onClick={() => void proposals.fetchNextPage()}
        >
          {proposals.isFetchingNextPage ? 'Loading…' : 'Load more'}
        </Button>
      )}
    </div>
  );
}

function DecisionButtons({
  what,
  labels: [accept, reject],
  disabled,
  onDecide,
}: {
  /** Completes the buttons' accessible names. */
  what: string;
  labels: [accept: string, reject: string];
  disabled: boolean;
  onDecide: (decision: Decision) => void;
}) {
  return (
    <div className="flex gap-2">
      <Can permission="tools:write">
        <Button
          size="sm"
          variant="outline"
          aria-label={`Accept ${what}`}
          disabled={disabled}
          onClick={() => onDecide('accept')}
        >
          {accept}
        </Button>
      </Can>
      <Can permission="tools:write">
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Reject ${what}`}
          disabled={disabled}
          onClick={() => onDecide('reject')}
        >
          {reject}
        </Button>
      </Can>
    </div>
  );
}

function Value({ value }: { value: ProposalValue }) {
  if (typeof value === 'string') {
    return <p className="whitespace-pre-wrap break-words">{value}</p>;
  }
  return (
    <ul className="space-y-1">
      {value.map((entry, index) => (
        <li key={index} className="break-words">
          {typeof entry === 'string' ? (
            entry
          ) : (
            <>
              {entry.description}
              <code className="block break-all font-mono text-xs text-muted-foreground">
                {JSON.stringify(entry.input)}
              </code>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
