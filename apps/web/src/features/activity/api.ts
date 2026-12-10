import {
  activityDetailSchema,
  activityItemSchema,
  type ExecutionErrorCode,
  type InvocationCallerValue,
  pageSchema,
} from '@specagentify/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { apiDownload, apiFetch } from '@/lib/api-client';

export const timeRanges = ['1h', '24h', '7d', '30d'] as const;
export type TimeRange = (typeof timeRanges)[number];
export const timeRangeLabels: Record<TimeRange, string> = {
  '1h': 'Last hour',
  '24h': 'Last 24 hours',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
};
const RANGE_MS: Record<TimeRange, number> = {
  '1h': 3_600_000,
  '24h': 86_400_000,
  '7d': 7 * 86_400_000,
  '30d': 30 * 86_400_000,
};

export type ActivityFilters = {
  projectSlug?: string;
  toolId?: string;
  apiKeyId?: string;
  status?: 'ok' | 'error';
  errorCode?: ExecutionErrorCode;
  caller?: InvocationCallerValue;
  range?: TimeRange;
};

/** API query for the filters; the time range becomes `from` at request time. */
export function activityQuery(
  filters: ActivityFilters,
  now = Date.now(),
): URLSearchParams {
  const params = new URLSearchParams();
  const { range, ...rest } = filters;
  for (const [key, value] of Object.entries(rest)) {
    if (value) params.set(key, value);
  }
  if (range) params.set('from', new Date(now - RANGE_MS[range]).toISOString());
  return params;
}

export const activityKeys = {
  all: (workspaceId: string) => ['ws', workspaceId, 'activity'] as const,
  list: (workspaceId: string, filters: ActivityFilters) =>
    ['ws', workspaceId, 'activity', 'list', filters] as const,
  detail: (workspaceId: string, id: string) =>
    ['ws', workspaceId, 'activity', 'detail', id] as const,
};

const activityPageSchema = pageSchema(activityItemSchema);

export function useActivity(filters: ActivityFilters) {
  const workspaceId = useWorkspace().workspace.id;
  return useInfiniteQuery({
    queryKey: activityKeys.list(workspaceId, filters),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) => {
      const params = activityQuery(filters);
      params.set('limit', '50');
      if (pageParam) params.set('cursor', pageParam);
      return activityPageSchema.parse(
        await apiFetch(`/activity?${params.toString()}`, { workspaceId, signal }),
      );
    },
    getNextPageParam: (last) => last.nextCursor,
  });
}

export function useActivityDetail(id: string | null) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: activityKeys.detail(workspaceId, id ?? ''),
    enabled: id !== null,
    queryFn: async ({ signal }) =>
      activityDetailSchema.parse(
        await apiFetch(`/activity/${encodeURIComponent(id!)}`, { workspaceId, signal }),
      ),
  });
}

/** Downloads the filtered metadata as a file (the API streams it). */
export async function downloadActivity(
  workspaceId: string,
  filters: ActivityFilters,
  format: 'csv' | 'json',
): Promise<void> {
  const params = activityQuery(filters);
  params.set('format', format);
  const blob = await apiDownload(`/activity/export?${params.toString()}`, {
    workspaceId,
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `activity-${new Date().toISOString().slice(0, 10)}.${format}`;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
