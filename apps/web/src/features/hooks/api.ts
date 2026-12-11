import {
  type CreateHookInput,
  type Hook,
  type HookDryRunInput,
  type HookDryRunResult,
  hookDryRunResultSchema,
  type HookPhase,
  hookSchema,
  type UpdateHookInput,
} from '@specagentify/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { apiFetch } from '@/lib/api-client';

export type HookQuery = { projectId?: string; toolId?: string; phase?: HookPhase };

export const hookKeys = {
  list: (workspaceId: string, query: HookQuery) =>
    ['ws', workspaceId, 'hooks', 'list', query] as const,
};

const listSchema = z.array(hookSchema);

/** In run order; with a project or tool, the hooks that can apply to it. */
export function useHooks(query: HookQuery = {}) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: hookKeys.list(workspaceId, query),
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams(
        Object.entries(query).filter((entry): entry is [string, string] => !!entry[1]),
      );
      const suffix = params.size ? `?${params.toString()}` : '';
      return listSchema.parse(
        await apiFetch(`/hooks${suffix}`, { workspaceId, signal }),
      );
    },
  });
}

function useHookMutation<Input, Output>(
  run: (input: Input, workspaceId: string) => Promise<Output>,
) {
  const workspaceId = useWorkspace().workspace.id;
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input) => run(input, workspaceId),
    // Tool pages change too (the published output schema).
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: ['ws', workspaceId] }),
  });
}

export function useCreateHook() {
  return useHookMutation(async (body: CreateHookInput, workspaceId): Promise<Hook> =>
    hookSchema.parse(await apiFetch('/hooks', { method: 'POST', body, workspaceId })),
  );
}

export function useUpdateHook() {
  return useHookMutation(
    async (
      { id, body }: { id: string; body: UpdateHookInput },
      workspaceId,
    ): Promise<Hook> =>
      hookSchema.parse(
        await apiFetch(`/hooks/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body,
          workspaceId,
        }),
      ),
  );
}

export function useDeleteHook() {
  return useHookMutation(async (id: string, workspaceId): Promise<void> => {
    await apiFetch(`/hooks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      workspaceId,
    });
  });
}

/** Steps applied to a sample on the server; nothing is saved or sent. */
export function useHookDryRun() {
  const workspaceId = useWorkspace().workspace.id;
  return useMutation({
    mutationFn: async (body: HookDryRunInput): Promise<HookDryRunResult> =>
      hookDryRunResultSchema.parse(
        await apiFetch('/hooks/dry-run', { method: 'POST', body, workspaceId }),
      ),
  });
}
