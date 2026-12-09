import type { ToolDetail } from '@specagentify/shared';
import { ArrowLeft, ShieldAlert } from 'lucide-react';
import { NavLink, Outlet, useOutletContext, useParams, Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useProjectSlug } from '@/features/projects/project-layout';
import { describeError } from '@/lib/error-actions';
import { cn } from '@/lib/utils';
import { useTool, useUpdateTool } from './api';
import { EnabledSwitch, ToolBadges } from './tool-badges';

export type ToolOutletContext = { slug: string; tool: ToolDetail };

export function useToolContext(): ToolOutletContext {
  return useOutletContext<ToolOutletContext>();
}

const tabs = [
  { to: '', label: 'Overview', end: true },
  { to: 'schema', label: 'Schema', end: false },
  { to: 'edit', label: 'Edit', end: false },
  { to: 'try', label: 'Try it', end: false },
];

export function ToolDetailLayout() {
  const slug = useProjectSlug();
  const { toolId = '' } = useParams();
  const tool = useTool(slug, toolId);
  const update = useUpdateTool(slug, toolId);

  if (tool.isPending) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="Loading tool">
        <Skeleton className="h-6 w-72" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (tool.isError) {
    return <ErrorState error={tool.error} onRetry={() => void tool.refetch()} />;
  }
  const data = tool.data;

  const markReviewed = async () => {
    try {
      await update.mutateAsync({ version: data.version, reviewed: true });
      toast.success('Marked as reviewed. You can enable it now.');
    } catch (error) {
      const described = describeError(error);
      toast.error(described.title, { description: described.description });
    }
  };

  return (
    <div className="space-y-4">
      <Link
        to=".."
        relative="path"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden /> All tools
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="break-all font-mono text-lg font-semibold">{data.wireName}</h2>
          <p className="font-mono text-xs text-muted-foreground">
            <span className="font-semibold">{data.method}</span> {data.path}
          </p>
          <ToolBadges tool={data} />
        </div>
        <div className="flex items-center gap-2 text-sm">
          Enabled <EnabledSwitch slug={slug} tool={data} />
        </div>
      </div>

      {data.reviewRequired && (
        <div
          role="alert"
          className="flex flex-wrap items-start gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm"
        >
          <ShieldAlert
            className="mt-0.5 h-4 w-4 shrink-0 text-destructive"
            aria-hidden
          />
          <p className="min-w-0 flex-1">
            The definition contains text that may try to instruct AI agents, so the tool
            stays disabled. Check the description and parameters below; edit what is
            wrong, then mark it reviewed.
          </p>
          <Can permission="tools:write">
            <Button
              size="sm"
              variant="outline"
              disabled={update.isPending}
              onClick={() => void markReviewed()}
            >
              Mark reviewed
            </Button>
          </Can>
        </div>
      )}

      <nav aria-label="Tool sections" className="flex gap-1 border-b">
        {tabs.map((tab) => (
          <NavLink
            key={tab.label}
            to={tab.to}
            end={tab.end}
            className={({ isActive }) =>
              cn(
                '-mb-px border-b-2 px-3 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                isActive
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )
            }
          >
            {tab.label}
          </NavLink>
        ))}
      </nav>
      <Outlet context={{ slug, tool: data } satisfies ToolOutletContext} />
    </div>
  );
}
