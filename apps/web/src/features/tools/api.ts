import {
  type BulkToolActionInput,
  type BulkToolResult,
  bulkToolResultSchema,
  type ExecuteToolRequest,
  type ExecutionResult,
  executionResultSchema,
  type ManualToolDefinitionInput,
  pageSchema,
  type ToolDetail,
  toolDetailSchema,
  toolSummarySchema,
  type UpdateToolInput,
} from '@specagentify/shared';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { apiFetch } from '@/lib/api-client';

export type ToolFilters = {
  q?: string;
  enabled?: boolean;
  status?: 'active' | 'removed';
  kind?: 'read' | 'write';
  reviewRequired?: boolean;
  source?: 'OPENAPI' | 'MANUAL';
  sort?: 'name' | 'quality';
};

const toolsPath = (slug: string) => `/projects/${encodeURIComponent(slug)}/tools`;

export const toolKeys = {
  all: (workspaceId: string, slug: string) =>
    ['ws', workspaceId, 'projects', 'detail', slug, 'tools'] as const,
  list: (workspaceId: string, slug: string, filters: ToolFilters) =>
    ['ws', workspaceId, 'projects', 'detail', slug, 'tools', 'list', filters] as const,
  detail: (workspaceId: string, slug: string, toolId: string) =>
    ['ws', workspaceId, 'projects', 'detail', slug, 'tools', 'detail', toolId] as const,
};

const toolPageSchema = pageSchema(toolSummarySchema);

export function useTools(slug: string, filters: ToolFilters) {
  const workspaceId = useWorkspace().workspace.id;
  return useInfiniteQuery({
    queryKey: toolKeys.list(workspaceId, slug, filters),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: '50' });
      for (const [key, value] of Object.entries(filters)) {
        if (value !== undefined && value !== '') params.set(key, String(value));
      }
      if (pageParam) params.set('cursor', pageParam);
      return toolPageSchema.parse(
        await apiFetch(`${toolsPath(slug)}?${params.toString()}`, {
          workspaceId,
          signal,
        }),
      );
    },
    getNextPageParam: (last) => last.nextCursor,
  });
}

export function useTool(slug: string, toolId: string) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: toolKeys.detail(workspaceId, slug, toolId),
    queryFn: async ({ signal }) =>
      toolDetailSchema.parse(
        await apiFetch(`${toolsPath(slug)}/${encodeURIComponent(toolId)}`, {
          workspaceId,
          signal,
        }),
      ),
  });
}

/** Every tool change invalidates the list and seeds the detail cache. */
function useToolMutation<Input, Output>(
  slug: string,
  run: (input: Input, workspaceId: string) => Promise<Output>,
) {
  const workspaceId = useWorkspace().workspace.id;
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input) => run(input, workspaceId),
    onSuccess: (result) => {
      const detail = toolDetailSchema.safeParse(result);
      if (detail.success) {
        queryClient.setQueryData(
          toolKeys.detail(workspaceId, slug, detail.data.id),
          detail.data,
        );
      }
      void queryClient.invalidateQueries({
        queryKey: [...toolKeys.all(workspaceId, slug), 'list'],
      });
    },
  });
}

export function useUpdateTool(slug: string, toolId: string) {
  return useToolMutation(
    slug,
    async (input: UpdateToolInput, workspaceId): Promise<ToolDetail> =>
      toolDetailSchema.parse(
        await apiFetch(`${toolsPath(slug)}/${encodeURIComponent(toolId)}`, {
          method: 'PATCH',
          body: input,
          workspaceId,
        }),
      ),
  );
}

export function useBulkTools(slug: string) {
  return useToolMutation(
    slug,
    async (input: BulkToolActionInput, workspaceId): Promise<BulkToolResult> =>
      bulkToolResultSchema.parse(
        await apiFetch(`${toolsPath(slug)}/bulk`, {
          method: 'POST',
          body: input,
          workspaceId,
        }),
      ),
  );
}

export function useCreateManualTool(slug: string) {
  return useToolMutation(
    slug,
    async (input: ManualToolDefinitionInput, workspaceId): Promise<ToolDetail> =>
      toolDetailSchema.parse(
        await apiFetch(`${toolsPath(slug)}/manual`, {
          method: 'POST',
          body: input,
          workspaceId,
        }),
      ),
  );
}

export function useUpdateManualTool(slug: string, toolId: string) {
  return useToolMutation(
    slug,
    async (
      input: { version: number; definition: ManualToolDefinitionInput },
      workspaceId,
    ): Promise<ToolDetail> =>
      toolDetailSchema.parse(
        await apiFetch(`${toolsPath(slug)}/${encodeURIComponent(toolId)}/manual`, {
          method: 'PUT',
          body: input,
          workspaceId,
        }),
      ),
  );
}

export function useDeleteTool(slug: string) {
  return useToolMutation(slug, async (toolId: string, workspaceId): Promise<null> => {
    await apiFetch(`${toolsPath(slug)}/${encodeURIComponent(toolId)}`, {
      method: 'DELETE',
      workspaceId,
    });
    return null;
  });
}

/** Runs the tool through the same pipeline agents use (never cached). */
export function useExecuteTool(slug: string, toolId: string) {
  const workspaceId = useWorkspace().workspace.id;
  return useMutation({
    mutationFn: async (body: ExecuteToolRequest): Promise<ExecutionResult> =>
      executionResultSchema.parse(
        await apiFetch(`${toolsPath(slug)}/${encodeURIComponent(toolId)}/execute`, {
          method: 'POST',
          body,
          workspaceId,
        }),
      ),
  });
}
