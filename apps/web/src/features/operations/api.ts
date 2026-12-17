import {
  isOperationActive,
  type Operation,
  type OperationDetail,
  operationDetailSchema,
  operationSchema,
  type OperationStatus,
  type OperationType,
  pageSchema,
} from '@specagentify/shared';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { apiFetch } from '@/lib/api-client';

export type OperationFilters = {
  type?: OperationType;
  status?: OperationStatus;
  deadLettered?: boolean;
  projectSlug?: string;
};

/** Poll while anything shown is still queued or running (03 UX principle 6). */
export const ACTIVE_POLL_MS = 3_000;

export const operationKeys = {
  all: (workspaceId: string) => ['ws', workspaceId, 'operations'] as const,
  list: (workspaceId: string, filters: OperationFilters) =>
    ['ws', workspaceId, 'operations', 'list', filters] as const,
  detail: (workspaceId: string, id: string) =>
    ['ws', workspaceId, 'operations', 'detail', id] as const,
};

const operationPageSchema = pageSchema(operationSchema);

const anyActive = (operations: Operation[]): boolean =>
  operations.some((operation) => isOperationActive(operation.status));

export function useOperations(
  filters: OperationFilters,
  /** Keep checking for new operations this often while none is active. */
  idlePollMs: number | false = false,
) {
  const workspaceId = useWorkspace().workspace.id;
  return useInfiniteQuery({
    queryKey: operationKeys.list(workspaceId, filters),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: '50' });
      if (filters.type) params.set('type', filters.type);
      if (filters.status) params.set('status', filters.status);
      if (filters.deadLettered) params.set('deadLettered', 'true');
      if (filters.projectSlug) params.set('projectSlug', filters.projectSlug);
      if (pageParam) params.set('cursor', pageParam);
      return operationPageSchema.parse(
        await apiFetch(`/operations?${params.toString()}`, { workspaceId, signal }),
      );
    },
    getNextPageParam: (last) => last.nextCursor,
    refetchInterval: (query) =>
      anyActive(query.state.data?.pages.flatMap((page) => page.items) ?? [])
        ? ACTIVE_POLL_MS
        : idlePollMs,
  });
}

/**
 * The latest operation that matches, live. Calls `onFinished` when one ends
 * while the page is open (not for what had already ended when it loaded).
 */
export function useLatestOperation(
  filters: OperationFilters,
  idlePollMs: number | false,
  onFinished: () => void,
) {
  const operations = useOperations(filters, idlePollMs);
  const latest = operations.data?.pages[0]?.items[0];
  const active = latest !== undefined && isOperationActive(latest.status);
  const finished = !operations.data
    ? undefined
    : latest && !active
      ? `${latest.id} ${latest.attempt}`
      : null;
  const seen = useRef(finished);
  useEffect(() => {
    if (finished && seen.current !== undefined && seen.current !== finished) {
      onFinished();
    }
    seen.current = finished;
  });
  return { latest, active };
}

export function useOperation(id: string | null) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: operationKeys.detail(workspaceId, id ?? ''),
    enabled: id !== null,
    queryFn: async ({ signal }) =>
      operationDetailSchema.parse(
        await apiFetch(`/operations/${encodeURIComponent(id!)}`, {
          workspaceId,
          signal,
        }),
      ),
    refetchInterval: (query) => {
      const data = query.state.data;
      return data && anyActive([data, ...data.children]) ? ACTIVE_POLL_MS : false;
    },
  });
}

export type OperationAction = 'retry' | 'requeue' | 'cancel';

export function useOperationAction(action: OperationAction) {
  const queryClient = useQueryClient();
  const workspaceId = useWorkspace().workspace.id;
  return useMutation({
    mutationFn: async (id: string): Promise<OperationDetail> =>
      operationDetailSchema.parse(
        await apiFetch(`/operations/${encodeURIComponent(id)}/${action}`, {
          method: 'POST',
          workspaceId,
        }),
      ),
    onSuccess: (operation) => {
      queryClient.setQueryData(
        operationKeys.detail(workspaceId, operation.id),
        operation,
      );
      void queryClient.invalidateQueries({
        queryKey: [...operationKeys.all(workspaceId), 'list'],
      });
    },
  });
}
