import {
  type ActivityItem,
  type ExecutionErrorCode,
  executionErrorCodes,
  invocationCallers,
  type InvocationCallerValue,
} from '@specagentify/shared';
import { Activity, Download, Filter } from 'lucide-react';
import { useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { type Column, DataTable } from '@/components/data-table';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useApiKeys } from '@/features/api-keys/api';
import { useProjects } from '@/features/projects/api';
import { useTools } from '@/features/tools/api';
import { usePermission, useWorkspace } from '@/features/workspaces/workspace-context';
import { describeError } from '@/lib/error-actions';
import { formatDuration, formatRelative } from '@/lib/format';
import { cn } from '@/lib/utils';
import {
  type ActivityFilters,
  downloadActivity,
  type TimeRange,
  timeRangeLabels,
  timeRanges,
  useActivity,
} from './api';
import { ActivityDetailDialog } from './activity-detail-dialog';
import { ActivityStatusBadge, callerLabel } from './activity-status';

/** Opens the detail dialog; in the URL so it can be shared and closed with Back. */
export const CALL_PARAM = 'call';
const FILTER_PARAMS = ['project', 'tool', 'key', 'status', 'code', 'caller', 'range'];

const selectClass =
  'h-9 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

const oneOf = <T extends string>(
  values: readonly T[],
  raw: string | null,
): T | undefined =>
  (values as readonly string[]).includes(raw ?? '') ? (raw as T) : undefined;

/** URL search params → filters (unknown values are ignored). */
export function filtersFromParams(
  params: URLSearchParams,
  projectSlug?: string,
): ActivityFilters {
  const uuid = (raw: string | null) =>
    raw && /^[0-9a-f-]{36}$/i.test(raw) ? raw : undefined;
  const filters: ActivityFilters = {
    projectSlug: projectSlug ?? (params.get('project') || undefined),
    toolId: uuid(params.get('tool')),
    apiKeyId: uuid(params.get('key')),
    status: oneOf(['ok', 'error'] as const, params.get('status')),
    errorCode: oneOf<ExecutionErrorCode>(executionErrorCodes, params.get('code')),
    caller: oneOf<InvocationCallerValue>(invocationCallers, params.get('caller')),
    range: oneOf<TimeRange>(timeRanges, params.get('range')),
  };
  return Object.fromEntries(
    Object.entries(filters).filter(([, value]) => value !== undefined),
  ) as ActivityFilters;
}

/**
 * The activity log: every tool call, newest first, with filters kept in the
 * URL. Used for the whole workspace and, with `projectSlug`, a project tab.
 */
export function ActivityView({ projectSlug }: { projectSlug?: string }) {
  const [params, setParams] = useSearchParams();
  const filters = filtersFromParams(params, projectSlug);
  const filtered =
    FILTER_PARAMS.some((key) => key !== 'project' && params.has(key)) ||
    (!projectSlug && params.has('project'));
  const activity = useActivity(filters);
  const rows = activity.data?.pages.flatMap((page) => page.items);
  const workspaceId = useWorkspace().workspace.id;
  const [exporting, setExporting] = useState(false);

  const update = (changes: Record<string, string | null>) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        for (const [key, value] of Object.entries(changes)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace: true },
    );

  const exportAs = async (format: 'csv' | 'json') => {
    setExporting(true);
    try {
      await downloadActivity(workspaceId, filters, format);
    } catch (error) {
      const described = describeError(error);
      toast.error(described.title, { description: described.description });
    } finally {
      setExporting(false);
    }
  };

  const columns: Column<ActivityItem>[] = [
    {
      id: 'time',
      header: 'Time',
      className: 'whitespace-nowrap',
      cell: (item) => (
        <Link
          to={{ search: withParam(params, CALL_PARAM, item.id) }}
          className="hover:underline focus-visible:underline focus-visible:outline-none"
        >
          <time dateTime={item.createdAt}>{formatRelative(item.createdAt)}</time>
        </Link>
      ),
    },
    {
      id: 'tool',
      header: 'Tool',
      cell: (item) => (
        <span className="break-all font-mono text-xs">{item.toolName}</span>
      ),
    },
    ...(projectSlug
      ? []
      : [
          {
            id: 'project',
            header: 'Project',
            hideOnMobile: true,
            cell: (item: ActivityItem) => (
              <Link to={`/projects/${item.project.slug}`} className="hover:underline">
                {item.project.name}
              </Link>
            ),
          },
        ]),
    {
      id: 'caller',
      header: 'Caller',
      hideOnMobile: true,
      cell: (item) => <span className="text-sm">{callerLabel(item)}</span>,
    },
    {
      id: 'status',
      header: 'Status',
      cell: (item) => <ActivityStatusBadge ok={item.ok} code={item.errorCode} />,
    },
    {
      id: 'latency',
      header: 'Latency',
      hideOnMobile: true,
      className: 'whitespace-nowrap tabular-nums',
      cell: (item) => formatDuration(item.durationMs),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div
          role="group"
          aria-label="Quick filters"
          className="inline-flex rounded-md border p-0.5"
        >
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={filters.status === 'error'}
            className={cn(filters.status === 'error' && 'bg-secondary')}
            onClick={() =>
              update({ status: filters.status === 'error' ? null : 'error' })
            }
          >
            Errors only
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={filters.range === '1h'}
            className={cn(filters.range === '1h' && 'bg-secondary')}
            onClick={() => update({ range: filters.range === '1h' ? null : '1h' })}
          >
            Last hour
          </Button>
        </div>
        <FilterSelect
          label="Time"
          value={filters.range ?? ''}
          onChange={(value) => update({ range: value })}
          options={[
            ['', 'Any time'],
            ...timeRanges.map((range) => [range, timeRangeLabels[range]] as const),
          ]}
        />
        {!projectSlug && (
          <ProjectFilter
            value={filters.projectSlug}
            onChange={(v) => update({ project: v, tool: null })}
          />
        )}
        {filters.projectSlug && (
          <ToolFilter
            projectSlug={filters.projectSlug}
            value={filters.toolId}
            onChange={(value) => update({ tool: value })}
          />
        )}
        <FilterSelect
          label="Status"
          value={filters.status ?? ''}
          onChange={(value) => update({ status: value })}
          options={[
            ['', 'Any status'],
            ['ok', 'Succeeded'],
            ['error', 'Failed'],
          ]}
        />
        <FilterSelect
          label="Error"
          value={filters.errorCode ?? ''}
          onChange={(value) => update({ code: value })}
          options={[
            ['', 'Any error'],
            ...executionErrorCodes.map((code) => [code, code] as const),
          ]}
        />
        <FilterSelect
          label="Caller"
          value={filters.caller ?? ''}
          onChange={(value) => update({ caller: value })}
          options={[
            ['', 'Anyone'],
            ['MCP', 'Agents (MCP)'],
            ['CONSOLE', 'Console (Try it)'],
            ['EVAL', 'Evaluation'],
          ]}
        />
        <KeyFilter
          value={filters.apiKeyId}
          onChange={(value) => update({ key: value })}
        />
        <div className="ml-auto">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" disabled={exporting}>
                <Download aria-hidden="true" />
                {exporting ? 'Exporting…' : 'Export'}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void exportAs('csv')}>
                CSV
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void exportAs('json')}>
                JSON
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {activity.isError ? (
        <ErrorState error={activity.error} onRetry={() => void activity.refetch()} />
      ) : (
        <DataTable
          label="Tool calls"
          columns={columns}
          rows={rows}
          getRowId={(item) => item.id}
          loading={activity.isPending}
          empty={
            filtered ? (
              <EmptyState
                icon={Filter}
                title="No matching calls"
                description="No tool calls match these filters."
                action={
                  <Button
                    variant="outline"
                    onClick={() =>
                      update(
                        Object.fromEntries(FILTER_PARAMS.map((key) => [key, null])),
                      )
                    }
                  >
                    Clear filters
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon={Activity}
                title="No tool calls yet"
                description="Calls from agents (MCP) and from Try it show up here, with status, latency and errors."
              />
            )
          }
          footer={
            activity.hasNextPage ? (
              <Button
                variant="ghost"
                className="w-full"
                disabled={activity.isFetchingNextPage}
                onClick={() => void activity.fetchNextPage()}
              >
                {activity.isFetchingNextPage ? 'Loading…' : 'Load more'}
              </Button>
            ) : undefined
          }
        />
      )}

      <ActivityDetailDialog
        id={params.get(CALL_PARAM)}
        onClose={() => update({ [CALL_PARAM]: null })}
      />
    </div>
  );
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string | null) => void;
  options: ReadonlyArray<readonly [string, string]>;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <select
        id={id}
        className={selectClass}
        value={value}
        onChange={(event) => onChange(event.target.value || null)}
      >
        {options.map(([optionValue, optionLabel]) => (
          <option key={optionValue} value={optionValue}>
            {optionLabel}
          </option>
        ))}
      </select>
    </div>
  );
}

function ProjectFilter({
  value,
  onChange,
}: {
  value?: string;
  onChange: (value: string | null) => void;
}) {
  const projects = useProjects();
  const items = projects.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <FilterSelect
      label="Project"
      value={value ?? ''}
      onChange={onChange}
      options={[['', 'All projects'], ...items.map((p) => [p.slug, p.name] as const)]}
    />
  );
}

function ToolFilter({
  projectSlug,
  value,
  onChange,
}: {
  projectSlug: string;
  value?: string;
  onChange: (value: string | null) => void;
}) {
  const tools = useTools(projectSlug, {});
  const items = tools.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <FilterSelect
      label="Tool"
      value={value ?? ''}
      onChange={onChange}
      options={[['', 'All tools'], ...items.map((t) => [t.id, t.wireName] as const)]}
    />
  );
}

/** Only people who can list API keys get this filter. */
function KeyFilter({
  value,
  onChange,
}: {
  value?: string;
  onChange: (value: string | null) => void;
}) {
  const allowed = usePermission('apikeys:manage:own');
  const keys = useApiKeys(allowed);
  if (!allowed) return null;
  return (
    <FilterSelect
      label="API key"
      value={value ?? ''}
      onChange={onChange}
      options={[
        ['', 'Any key'],
        ...(keys.data ?? []).map((k) => [k.id, k.name] as const),
      ]}
    />
  );
}

function withParam(params: URLSearchParams, key: string, value: string): string {
  const next = new URLSearchParams(params);
  next.set(key, value);
  return `?${next.toString()}`;
}
