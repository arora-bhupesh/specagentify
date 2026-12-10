import {
  type CreatePolicyInput,
  type Policy,
  type PolicyPreviewInput,
  policyPreviewResultSchema,
  policySchema,
  type UpdatePolicyInput,
} from '@specagentify/shared';
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { z } from 'zod';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { apiFetch } from '@/lib/api-client';

export type PolicyQuery = { projectId?: string; toolId?: string };

export const policyKeys = {
  all: (workspaceId: string) => ['ws', workspaceId, 'policies'] as const,
  list: (workspaceId: string, query: PolicyQuery) =>
    ['ws', workspaceId, 'policies', 'list', query] as const,
  preview: (workspaceId: string, slug: string, input: PolicyPreviewInput) =>
    ['ws', workspaceId, 'policies', 'preview', slug, input] as const,
};

const listSchema = z.array(policySchema);

/** Ordered as agents see them; with a project or tool, what applies to it. */
export function usePolicies(query: PolicyQuery = {}) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: policyKeys.list(workspaceId, query),
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams(
        Object.entries(query).filter((entry): entry is [string, string] => !!entry[1]),
      );
      const suffix = params.size ? `?${params.toString()}` : '';
      return listSchema.parse(
        await apiFetch(`/policies${suffix}`, { workspaceId, signal }),
      );
    },
  });
}

/** What the agent sees, and whether a call would be allowed. */
export function usePolicyPreview(slug: string, input: PolicyPreviewInput) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: policyKeys.preview(workspaceId, slug, input),
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      policyPreviewResultSchema.parse(
        await apiFetch(`/projects/${encodeURIComponent(slug)}/policies/preview`, {
          method: 'POST',
          body: input,
          workspaceId,
          signal,
        }),
      ),
  });
}

function usePolicyMutation<Input, Output>(
  run: (input: Input, workspaceId: string) => Promise<Output>,
) {
  const workspaceId = useWorkspace().workspace.id;
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input) => run(input, workspaceId),
    // Previews and tool pages change with policies too.
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: ['ws', workspaceId] }),
  });
}

export function useCreatePolicy() {
  return usePolicyMutation(
    async (body: CreatePolicyInput, workspaceId): Promise<Policy> =>
      policySchema.parse(
        await apiFetch('/policies', { method: 'POST', body, workspaceId }),
      ),
  );
}

export function useUpdatePolicy() {
  return usePolicyMutation(
    async (
      { id, body }: { id: string; body: UpdatePolicyInput },
      workspaceId,
    ): Promise<Policy> =>
      policySchema.parse(
        await apiFetch(`/policies/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body,
          workspaceId,
        }),
      ),
  );
}

export function useDeletePolicy() {
  return usePolicyMutation(async (id: string, workspaceId): Promise<void> => {
    await apiFetch(`/policies/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      workspaceId,
    });
  });
}
