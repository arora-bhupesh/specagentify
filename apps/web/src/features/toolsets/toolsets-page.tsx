import type { ProjectDetail, Toolset } from '@specagentify/shared';
import { Layers, Plus } from 'lucide-react';
import { Link, useOutletContext } from 'react-router-dom';
import { Can } from '@/components/can';
import { CopyButton } from '@/components/copy-button';
import { type Column, DataTable } from '@/components/data-table';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';
import { mcpUrl } from '@/config/env';
import { formatRelative } from '@/lib/format';
import { useToolsets } from './api';

/** Project tab: the project's toolsets, each with its own MCP endpoint (S20). */
export function ToolsetsPage() {
  const project = useOutletContext<ProjectDetail>();
  const toolsets = useToolsets(project.slug);

  const columns: Column<Toolset>[] = [
    {
      id: 'name',
      header: 'Toolset',
      cell: (toolset) => (
        <div className="min-w-0">
          <Link to={toolset.slug} className="font-medium hover:underline">
            {toolset.name}
          </Link>
          {toolset.description && (
            <p className="truncate text-xs text-muted-foreground">
              {toolset.description}
            </p>
          )}
        </div>
      ),
    },
    {
      id: 'endpoint',
      header: 'MCP endpoint',
      hideOnMobile: true,
      cell: (toolset) => {
        const url = mcpUrl(project.slug, toolset.slug);
        return url ? (
          <div className="flex items-center gap-1">
            <code className="truncate text-xs">{url}</code>
            <CopyButton value={url} label={`Copy the MCP URL of ${toolset.name}`} />
          </div>
        ) : (
          <code className="text-xs">{toolset.endpointPath}</code>
        );
      },
    },
    {
      id: 'tools',
      header: 'Tools',
      className: 'whitespace-nowrap tabular-nums',
      cell: (toolset) =>
        `${toolset.memberCount} ${toolset.memberCount === 1 ? 'tool' : 'tools'}`,
    },
    {
      id: 'updated',
      header: 'Updated',
      hideOnMobile: true,
      className: 'whitespace-nowrap',
      cell: (toolset) => (
        <time dateTime={toolset.updatedAt} className="text-muted-foreground">
          {formatRelative(toolset.updatedAt)}
        </time>
      ),
    },
  ];

  const newButton = (
    <Can permission="tools:write">
      <Button asChild>
        <Link to="new">
          <Plus aria-hidden /> New toolset
        </Link>
      </Button>
    </Can>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="max-w-prose text-sm text-muted-foreground">
          A toolset is a focused subset of this project’s tools with its own MCP URL.
          Agents pick the right tool more reliably from a short list, and an API key can
          be limited to a toolset.
        </p>
        {toolsets.data?.length ? newButton : null}
      </div>
      {toolsets.isError ? (
        <ErrorState error={toolsets.error} onRetry={() => void toolsets.refetch()} />
      ) : (
        <DataTable
          label="Toolsets"
          columns={columns}
          rows={toolsets.data}
          getRowId={(toolset) => toolset.id}
          loading={toolsets.isPending}
          empty={
            <EmptyState
              icon={Layers}
              title="No toolsets yet"
              description="Give each agent only the tools it needs, e.g. “Support bot: read orders and refunds”."
              action={newButton}
            />
          }
        />
      )}
    </div>
  );
}
