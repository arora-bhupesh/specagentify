import {
  type AuthProfile,
  authProfileSchema,
  type CreateAuthProfileInput,
  type UpdateAuthProfileInput,
} from '@specagentify/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { apiFetch } from '@/lib/api-client';

const profilesPath = (slug: string) =>
  `/projects/${encodeURIComponent(slug)}/auth-profiles`;

export const credentialKeys = {
  list: (workspaceId: string, slug: string) =>
    ['ws', workspaceId, 'projects', 'detail', slug, 'auth-profiles'] as const,
};

export function useCredentials(slug: string) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: credentialKeys.list(workspaceId, slug),
    queryFn: async ({ signal }) =>
      z
        .object({ items: z.array(authProfileSchema) })
        .parse(await apiFetch(profilesPath(slug), { workspaceId, signal })).items,
  });
}

function useCredentialMutation<Input, Output>(
  slug: string,
  run: (input: Input, workspaceId: string) => Promise<Output>,
) {
  const workspaceId = useWorkspace().workspace.id;
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input) => run(input, workspaceId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: credentialKeys.list(workspaceId, slug),
      });
      // Tool detail shows which credential applies.
      void queryClient.invalidateQueries({
        queryKey: ['ws', workspaceId, 'projects', 'detail', slug, 'tools'],
      });
    },
  });
}

export function useCreateCredential(slug: string) {
  return useCredentialMutation(
    slug,
    async (input: CreateAuthProfileInput, workspaceId): Promise<AuthProfile> =>
      authProfileSchema.parse(
        await apiFetch(profilesPath(slug), {
          method: 'POST',
          body: input,
          workspaceId,
        }),
      ),
  );
}

export function useUpdateCredential(slug: string) {
  return useCredentialMutation(
    slug,
    async (
      input: { id: string; body: UpdateAuthProfileInput },
      workspaceId,
    ): Promise<AuthProfile> =>
      authProfileSchema.parse(
        await apiFetch(`${profilesPath(slug)}/${encodeURIComponent(input.id)}`, {
          method: 'PATCH',
          body: input.body,
          workspaceId,
        }),
      ),
  );
}

export function useDeleteCredential(slug: string) {
  return useCredentialMutation(slug, async (id: string, workspaceId): Promise<null> => {
    await apiFetch(`${profilesPath(slug)}/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      workspaceId,
    });
    return null;
  });
}
