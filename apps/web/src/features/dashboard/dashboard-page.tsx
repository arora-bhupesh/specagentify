import type { ActivityStats, Attention } from '@specagentify/shared';
import { AlertTriangle, KeyRound, ListChecks, Plug, ShieldAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDuration, formatRelative } from '@/lib/format';
import { useActivityStats, useDashboard, useRecentErrors } from './api';
import { CallsChart, fillDays } from './calls-chart';
import { OnboardingChecklist } from './onboarding-checklist';

/** Home (S16): first-run checklist, what needs attention, and agent activity. */
export function DashboardPage() {
  const dashboard = useDashboard();
  return (
    <div className="space-y-6">
      <PageHeader
        title="Dashboard"
        description="What your agents are doing, and what needs you."
      />
      {dashboard.isPending ? (
        <Skeleton className="h-40 w-full" aria-label="Loading checklist" />
      ) : dashboard.isError ? (
        <ErrorState error={dashboard.error} onRetry={() => void dashboard.refetch()} />
      ) : (
        <>
          {!dashboard.data.onboarding.complete && (
            <OnboardingChecklist onboarding={dashboard.data.onboarding} />
          )}
          <AttentionList attention={dashboard.data.attention} />
        </>
      )}
      <ActivitySection />
    </div>
  );
}

function AttentionList({ attention }: { attention: Attention }) {
  const items: Array<{
    key: string;
    icon: ReactNode;
    text: string;
    to: string;
    link: string;
  }> = [];
  if (attention.failedOperations > 0) {
    items.push({
      key: 'ops',
      icon: <ListChecks aria-hidden className="size-4" />,
      text: `${attention.failedOperations} ${plural(attention.failedOperations, 'operation')} failed in the last 7 days`,
      to: '/operations?status=FAILED',
      link: 'Review',
    });
  }
  if (attention.reviewRequiredTools > 0) {
    items.push({
      key: 'lint',
      icon: <ShieldAlert aria-hidden className="size-4" />,
      text: `${attention.reviewRequiredTools} ${plural(attention.reviewRequiredTools, 'tool')} disabled by a critical lint finding`,
      to: '/projects',
      link: 'Open projects',
    });
  }
  if (attention.expiringKeys) {
    items.push({
      key: 'keys',
      icon: <KeyRound aria-hidden className="size-4" />,
      text: `${attention.expiringKeys} API ${attention.expiringKeys === 1 ? 'key expires' : 'keys expire'} within 14 days`,
      to: '/api-keys',
      link: 'Rotate',
    });
  }
  if (items.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="flex items-center gap-2 text-base">
          <AlertTriangle aria-hidden className="size-4 text-amber-600" />
          Needs attention
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {items.map((item) => (
            <li
              key={item.key}
              className="flex items-center justify-between gap-3 py-2 text-sm"
            >
              <span className="flex items-center gap-2">
                {item.icon}
                {item.text}
              </span>
              <Button size="sm" variant="outline" asChild>
                <Link to={item.to}>{item.link}</Link>
              </Button>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function ActivitySection() {
  const stats = useActivityStats();
  if (stats.isPending) {
    return (
      <div
        className="grid gap-4 sm:grid-cols-3"
        aria-busy="true"
        aria-label="Loading activity"
      >
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
      </div>
    );
  }
  if (stats.isError) {
    return <ErrorState error={stats.error} onRetry={() => void stats.refetch()} />;
  }
  if (stats.data.totals.calls === 0) {
    return (
      <EmptyState
        icon={Plug}
        title="No calls in the last 7 days"
        description="Once an agent calls your tools, you’ll see volume, errors and latency here."
        action={
          <Button asChild>
            <Link to="/connect">Connect an agent</Link>
          </Button>
        }
      />
    );
  }
  return <ActivityStatsView stats={stats.data} />;
}

function ActivityStatsView({ stats }: { stats: ActivityStats }) {
  const { totals } = stats;
  return (
    <section aria-label="Activity, last 7 days" className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Calls (7 days)" value={totals.calls.toLocaleString()} />
        <StatCard
          label="Error rate"
          value={`${(totals.errorRate * 100).toFixed(totals.errorRate < 0.1 ? 1 : 0)}%`}
          detail={`${totals.errors.toLocaleString()} failed`}
        />
        <StatCard
          label="p95 latency"
          value={totals.p95Ms === null ? '—' : formatDuration(Math.round(totals.p95Ms))}
          detail={
            totals.p50Ms === null
              ? undefined
              : `median ${formatDuration(Math.round(totals.p50Ms))}`
          }
        />
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle as="h2" className="text-base">
              Calls per day
            </CardTitle>
          </CardHeader>
          <CardContent>
            <CallsChart days={fillDays(stats.perDay, 7)} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle as="h2" className="text-base">
              Top tools
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ol className="space-y-2 text-sm">
              {stats.topTools.slice(0, 5).map((tool) => (
                <li
                  key={tool.toolId ?? tool.toolName}
                  className="flex justify-between gap-2"
                >
                  {tool.toolId ? (
                    <Link
                      to={`/activity?tool=${tool.toolId}&range=7d`}
                      className="truncate font-mono text-xs hover:underline"
                    >
                      {tool.toolName}
                    </Link>
                  ) : (
                    <span className="truncate font-mono text-xs">{tool.toolName}</span>
                  )}
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {tool.calls.toLocaleString()}
                    {tool.errors > 0 && (
                      <span className="text-destructive"> · {tool.errors} failed</span>
                    )}
                  </span>
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      </div>
      <RecentErrors />
    </section>
  );
}

function StatCard({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  detail?: string;
}) {
  return (
    <Card>
      <CardContent className="space-y-1 pt-6">
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="text-2xl font-semibold tabular-nums">{value}</p>
        {detail && <p className="text-xs text-muted-foreground">{detail}</p>}
      </CardContent>
    </Card>
  );
}

function RecentErrors() {
  const errors = useRecentErrors();
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle as="h2" className="text-base">
          Recent errors
        </CardTitle>
        <Button size="sm" variant="ghost" asChild>
          <Link to="/activity?status=error">See all</Link>
        </Button>
      </CardHeader>
      <CardContent>
        {errors.isPending ? (
          <Skeleton className="h-16 w-full" aria-label="Loading recent errors" />
        ) : errors.isError ? (
          <ErrorState error={errors.error} onRetry={() => void errors.refetch()} />
        ) : errors.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">No failed calls recently.</p>
        ) : (
          <ul className="divide-y text-sm">
            {errors.data.map((item) => (
              <li
                key={item.id}
                className="flex items-center justify-between gap-3 py-2"
              >
                <Link
                  to={`/activity?status=error&call=${item.id}`}
                  className="min-w-0 truncate hover:underline"
                >
                  <span className="font-mono text-xs">{item.toolName}</span>
                  <span className="text-muted-foreground">
                    {' '}
                    · {item.errorCode ?? 'Error'} · {item.project.name}
                  </span>
                </Link>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatRelative(item.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

const plural = (n: number, word: string) => (n === 1 ? word : `${word}s`);
