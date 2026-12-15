import {
  type CreateMcpGrantInput,
  type McpGrant,
  mcpGrantSchema,
} from '@specagentify/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { apiFetch } from '@/lib/api-client';
import { getSupabaseClient } from '@/lib/supabase';

/**
 * Connected apps (S19): MCP clients a person signed in to with OAuth, and what
 * each may reach. The grant lives in our API; the sign-in itself (consent,
 * refresh tokens) lives in Supabase's OAuth server.
 */
export const grantKeys = {
  list: (workspaceId: string) => ['ws', workspaceId, 'mcp-grants'] as const,
  signedIn: (userId: string | undefined) => ['oauth-signed-in-apps', userId] as const,
};

export function useMcpGrants(enabled = true) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: grantKeys.list(workspaceId),
    enabled,
    queryFn: async ({ signal }) =>
      z
        .object({ items: z.array(mcpGrantSchema) })
        .parse(await apiFetch('/mcp-grants', { workspaceId, signal })).items,
  });
}

/** Signs the client out at Supabase too, so connecting again shows consent. */
export async function signOutApp(clientId: string): Promise<void> {
  const supabase = getSupabaseClient();
  if (!supabase) return;
  const { error } = await supabase.auth.oauth.revokeGrant({ clientId });
  if (error) throw error;
}

export function useDisconnectApp() {
  const { workspace, session } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (grant: McpGrant) => {
      await apiFetch(`/mcp-grants/${encodeURIComponent(grant.id)}`, {
        method: 'DELETE',
        workspaceId: workspace.id,
      });
      // Only the person who signed in can end their own sign-in; access is
      // already gone either way, so a failure here is not an error.
      if (grant.user.id === session.user.id) {
        await signOutApp(grant.clientId).catch(() => undefined);
      }
    },
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: grantKeys.list(workspace.id) }),
  });
}

export async function createMcpGrant(
  workspaceId: string,
  input: CreateMcpGrantInput,
): Promise<McpGrant> {
  return mcpGrantSchema.parse(
    await apiFetch('/mcp-grants', { method: 'POST', body: input, workspaceId }),
  );
}

export async function deleteMcpGrant(workspaceId: string, id: string): Promise<void> {
  await apiFetch(`/mcp-grants/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    workspaceId,
  });
}

/** Apps signed in with this account at Supabase (any workspace). Null: not available. */
export function useSignedInApps(userId: string | undefined) {
  return useQuery({
    queryKey: grantKeys.signedIn(userId),
    enabled: userId !== undefined && getSupabaseClient() !== null,
    retry: false,
    queryFn: async () => {
      const { data, error } = await getSupabaseClient()!.auth.oauth.listGrants();
      if (error) throw error;
      return data;
    },
  });
}

export function useSignOutApp(userId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: signOutApp,
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: grantKeys.signedIn(userId) }),
  });
}
