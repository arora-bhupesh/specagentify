import {
  type ApiKeyView,
  apiKeySchema,
  type CreateApiKeyInput,
  type CreatedApiKey,
  createdApiKeySchema,
  type UpdateApiKeyInput,
} from '@specagentify/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { apiFetch } from '@/lib/api-client';

export const apiKeyKeys = {
  list: (workspaceId: string) => ['ws', workspaceId, 'api-keys'] as const,
};

const keyPath = (id: string) => `/api-keys/${encodeURIComponent(id)}`;

export function useApiKeys(enabled = true) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: apiKeyKeys.list(workspaceId),
    enabled,
    queryFn: async ({ signal }) =>
      z
        .object({ items: z.array(apiKeySchema) })
        .parse(await apiFetch('/api-keys', { workspaceId, signal })).items,
  });
}

function useApiKeyMutation<Input, Output>(
  run: (input: Input, workspaceId: string) => Promise<Output>,
) {
  const workspaceId = useWorkspace().workspace.id;
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input) => run(input, workspaceId),
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: apiKeyKeys.list(workspaceId) }),
  });
}

/** The response holds the full key: it is shown once and never cached. */
export function useCreateApiKey() {
  return useApiKeyMutation(
    async (input: CreateApiKeyInput, workspaceId): Promise<CreatedApiKey> =>
      createdApiKeySchema.parse(
        await apiFetch('/api-keys', { method: 'POST', body: input, workspaceId }),
      ),
  );
}

export function useUpdateApiKey() {
  return useApiKeyMutation(
    async (
      input: { id: string; body: UpdateApiKeyInput },
      workspaceId,
    ): Promise<ApiKeyView> =>
      apiKeySchema.parse(
        await apiFetch(keyPath(input.id), {
          method: 'PATCH',
          body: input.body,
          workspaceId,
        }),
      ),
  );
}

export function useRotateApiKey() {
  return useApiKeyMutation(async (id: string, workspaceId): Promise<CreatedApiKey> =>
    createdApiKeySchema.parse(
      await apiFetch(`${keyPath(id)}/rotate`, { method: 'POST', workspaceId }),
    ),
  );
}

export function useRevokeApiKey() {
  return useApiKeyMutation(async (id: string, workspaceId): Promise<ApiKeyView> =>
    apiKeySchema.parse(
      await apiFetch(`${keyPath(id)}/revoke`, { method: 'POST', workspaceId }),
    ),
  );
}

export function useDeleteApiKey() {
  return useApiKeyMutation(async (id: string, workspaceId): Promise<null> => {
    await apiFetch(keyPath(id), { method: 'DELETE', workspaceId });
    return null;
  });
}
