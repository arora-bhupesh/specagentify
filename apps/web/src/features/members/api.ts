import {
  type AuditEventView,
  type AuditQuery,
  auditEventSchema,
  type CreateInviteInput,
  type InviteCreated,
  inviteAcceptedSchema,
  inviteCreatedSchema,
  inviteListSchema,
  inviteLookupSchema,
  memberListSchema,
  memberSchema,
  pageSchema,
  securityEventListSchema,
  type WorkspaceRole,
  workspaceSchema,
} from '@specagentify/shared';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { sessionQueryKey, useWorkspace } from '@/features/workspaces/workspace-context';
import { apiDownload, apiFetch } from '@/lib/api-client';

export const membersKey = (workspaceId: string) =>
  ['ws', workspaceId, 'members'] as const;
export const invitesKey = (workspaceId: string) =>
  ['ws', workspaceId, 'invites'] as const;
const auditKey = (workspaceId: string) => ['ws', workspaceId, 'audit'] as const;

export function useMembers() {
  const { workspace } = useWorkspace();
  return useQuery({
    queryKey: membersKey(workspace.id),
    queryFn: async ({ signal }) =>
      memberListSchema.parse(
        await apiFetch(`/workspaces/${workspace.id}/members`, { signal }),
      ),
  });
}

export function useInvites(enabled: boolean) {
  const { workspace } = useWorkspace();
  return useQuery({
    queryKey: invitesKey(workspace.id),
    enabled,
    queryFn: async ({ signal }) =>
      inviteListSchema.parse(
        await apiFetch(`/workspaces/${workspace.id}/invites`, { signal }),
      ),
  });
}

/** Refreshes members, invites and the session (roles may have changed). */
function useMemberInvalidation() {
  const { workspace, session } = useWorkspace();
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: membersKey(workspace.id) }),
      queryClient.invalidateQueries({ queryKey: invitesKey(workspace.id) }),
      queryClient.invalidateQueries({ queryKey: auditKey(workspace.id) }),
      queryClient.invalidateQueries({ queryKey: sessionQueryKey(session.user.id) }),
    ]);
}

export function useChangeRole() {
  const { workspace } = useWorkspace();
  const invalidate = useMemberInvalidation();
  return useMutation({
    mutationFn: async ({ userId, role }: { userId: string; role: WorkspaceRole }) =>
      memberSchema.parse(
        await apiFetch(`/workspaces/${workspace.id}/members/${userId}`, {
          method: 'PATCH',
          body: { role },
        }),
      ),
    onSettled: invalidate,
  });
}

export function useRemoveMember() {
  const { workspace } = useWorkspace();
  const invalidate = useMemberInvalidation();
  return useMutation({
    mutationFn: (userId: string) =>
      apiFetch(`/workspaces/${workspace.id}/members/${userId}`, { method: 'DELETE' }),
    onSettled: invalidate,
  });
}

export function useCreateInvite() {
  const { workspace } = useWorkspace();
  const invalidate = useMemberInvalidation();
  return useMutation({
    mutationFn: async (input: CreateInviteInput): Promise<InviteCreated> =>
      inviteCreatedSchema.parse(
        await apiFetch(`/workspaces/${workspace.id}/invites`, {
          method: 'POST',
          body: input,
        }),
      ),
    onSettled: invalidate,
  });
}

export function useRevokeInvite() {
  const { workspace } = useWorkspace();
  const invalidate = useMemberInvalidation();
  return useMutation({
    mutationFn: (inviteId: string) =>
      apiFetch(`/workspaces/${workspace.id}/invites/${inviteId}`, { method: 'DELETE' }),
    onSettled: invalidate,
  });
}

export type AuditFilters = Pick<
  AuditQuery,
  'action' | 'actorId' | 'targetType' | 'from' | 'to'
>;

function auditParams(filters: AuditFilters): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (typeof value === 'string' && value) params.set(key, value);
  }
  return params;
}

export function useAuditLog(filters: AuditFilters) {
  const { workspace } = useWorkspace();
  return useInfiniteQuery({
    queryKey: [...auditKey(workspace.id), filters],
    initialPageParam: null as string | null,
    getNextPageParam: (page: { nextCursor: string | null }) => page.nextCursor,
    queryFn: async ({ pageParam, signal }) => {
      const params = auditParams(filters);
      params.set('limit', '50');
      if (pageParam) params.set('cursor', pageParam);
      return pageSchema(auditEventSchema).parse(
        await apiFetch(`/workspaces/${workspace.id}/audit?${params.toString()}`, {
          signal,
        }),
      );
    },
  });
}

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

const today = () => new Date().toISOString().slice(0, 10);

export async function downloadAuditCsv(workspaceId: string, filters: AuditFilters) {
  const blob = await apiDownload(
    `/workspaces/${workspaceId}/audit/export?${auditParams(filters).toString()}`,
  );
  saveBlob(blob, `audit-${today()}.csv`);
}

export async function downloadWorkspaceExport(workspaceId: string, slug: string) {
  const blob = await apiDownload(`/workspaces/${workspaceId}/export`, {
    method: 'POST',
  });
  saveBlob(blob, `${slug}-export-${today()}.json`);
}

export function useSecurityEvents() {
  return useQuery({
    queryKey: ['account', 'security-events'],
    queryFn: async ({ signal }) =>
      securityEventListSchema.parse(
        await apiFetch('/auth/security-events', { signal }),
      ),
  });
}

export function useCreateWorkspace() {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (name: string) =>
      workspaceSchema.parse(
        await apiFetch('/workspaces', { method: 'POST', body: { name } }),
      ),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: sessionQueryKey(session.user.id) }),
  });
}

export async function lookupInvite(token: string) {
  return inviteLookupSchema.parse(
    await apiFetch('/invites/lookup', { method: 'POST', body: { token } }),
  );
}

export async function acceptInvite(token: string) {
  return inviteAcceptedSchema.parse(
    await apiFetch('/invites/accept', { method: 'POST', body: { token } }),
  );
}

export type { AuditEventView };
