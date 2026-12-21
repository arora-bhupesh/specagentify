import type { ToolSummary } from '@specagentify/shared';
import { FileUp, Plus, Search, Wrench } from 'lucide-react';
import { useDeferredValue, useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Can } from '@/components/can';
import { type Column, DataTable } from '@/components/data-table';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useProjectSlug } from '@/features/projects/project-layout';
import { type ToolFilters, useTools } from './api';
import { BulkActions } from './bulk-actions';
import { FilterSelect } from './filter-select';
import { EnabledSwitch, ToolBadges } from './tool-badges';

function filtersFrom(params: URLSearchParams): ToolFilters {
  const pick = <T extends string>(
    key: string,
    allowed: readonly T[],
  ): T | undefined => {
    const value = params.get(key);
    return allowed.includes(value as T) ? (value as T) : undefined;
  };
  return {
    status: pick('status', ['active', 'removed'] as const),
    kind: pick('kind', ['read', 'write'] as const),
    source: pick('source', ['OPENAPI', 'MANUAL'] as const),
    sort: pick('sort', ['name', 'quality'] as const),
    reviewRequired: params.get('review') === '1' ? true : undefined,
  };
}

export function ToolsPage() {
  const slug = useProjectSlug();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const q = useDeferredValue(search.trim());
  const filters = { ...filtersFrom(params), ...(q ? { q } : {}) };
  const tools = useTools(slug, filters);
  const rows = tools.data?.pages.flatMap((page) => page.items);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const ids = { status: useId(), kind: useId(), sort: useId() };
  const filtered = Boolean(q || params.toString());

  const set = (key: string, value: string | null) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );

  const toggle = (id: string, on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const columns: Column<ToolSummary>[] = [
    {
      id: 'select',
      header: <span className="sr-only">Select</span>,
      className: 'w-8',
      cell: (tool) => (
        <input
          type="checkbox"
          className="h-4 w-4 accent-primary"
          aria-label={`Select ${tool.wireName}`}
          checked={selected.has(tool.id)}
          onChange={(event) => toggle(tool.id, event.target.checked)}
        />
      ),
    },
    {
      id: 'tool',
      header: 'Tool',
      cell: (tool) => (
        <div className="min-w-0">
          <Link
            to={tool.id}
            className="font-mono text-sm font-medium hover:underline focus-visible:underline focus-visible:outline-none"
          >
            {tool.wireName}
          </Link>
          {/* A width cap is what lets `truncate` work inside a table cell. */}
          <div
            className="max-w-xl truncate text-xs text-muted-foreground"
            title={tool.summary ?? undefined}
          >
            {tool.summary}
          </div>
          <ToolBadges tool={tool} />
        </div>
      ),
    },
    {
      id: 'endpoint',
      header: 'Endpoint',
      hideOnMobile: true,
      cell: (tool) => (
        <span className="font-mono text-xs">
          <span className="font-semibold">{tool.method}</span> {tool.path}
        </span>
      ),
    },
    {
      id: 'quality',
      header: 'Quality',
      hideOnMobile: true,
      className: 'tabular-nums',
      cell: (tool) => tool.qualityScore ?? '—',
    },
    {
      id: 'enabled',
      header: 'Enabled',
      cell: (tool) => <EnabledSwitch slug={slug} tool={tool} />,
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="relative w-64 max-w-full">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              type="search"
              aria-label="Search tools"
              placeholder="Name or path"
              className="pl-9"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <FilterSelect
            id={ids.status}
            label="Status"
            value={params.get('status')}
            onChange={(v) => set('status', v)}
            options={[
              ['', 'All'],
              ['active', 'In the spec'],
              ['removed', 'Removed from spec'],
            ]}
          />
          <FilterSelect
            id={ids.kind}
            label="Kind"
            value={params.get('kind')}
            onChange={(v) => set('kind', v)}
            options={[
              ['', 'All'],
              ['read', 'Read-only'],
              ['write', 'Changes data'],
            ]}
          />
          <FilterSelect
            id={ids.sort}
            label="Sort"
            value={params.get('sort')}
            onChange={(v) => set('sort', v)}
            options={[
              ['', 'Name'],
              ['quality', 'Lowest quality first'],
            ]}
          />
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={params.get('review') === '1'}
            onClick={() => set('review', params.get('review') === '1' ? null : '1')}
          >
            Needs review
          </Button>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" asChild>
            <Link to="../import">
              <FileUp aria-hidden /> Import spec
            </Link>
          </Button>
          <Can permission="tools:write">
            <Button asChild>
              <Link to="new">
                <Plus aria-hidden /> Manual tool
              </Link>
            </Button>
          </Can>
        </div>
      </div>

      <BulkActions slug={slug} selected={selected} setSelected={setSelected} />

      {tools.isError ? (
        <ErrorState error={tools.error} onRetry={() => void tools.refetch()} />
      ) : (
        <DataTable
          label="Tools"
          columns={columns}
          rows={rows}
          getRowId={(tool) => tool.id}
          loading={tools.isPending}
          empty={
            filtered ? (
              <EmptyState
                icon={Search}
                title="No matching tools"
                description="Nothing matches these filters."
                action={
                  <Button
                    variant="outline"
                    onClick={() => {
                      setSearch('');
                      setParams({}, { replace: true });
                    }}
                  >
                    Clear filters
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon={Wrench}
                title="No tools yet"
                description="Import an OpenAPI spec to generate tools, or add one by hand."
                action={
                  <Button asChild>
                    <Link to="../import">Import a spec</Link>
                  </Button>
                }
              />
            )
          }
          footer={
            tools.hasNextPage ? (
              <Button
                variant="ghost"
                className="w-full"
                disabled={tools.isFetchingNextPage}
                onClick={() => void tools.fetchNextPage()}
              >
                {tools.isFetchingNextPage ? 'Loading…' : 'Load more'}
              </Button>
            ) : undefined
          }
        />
      )}
    </div>
  );
}
