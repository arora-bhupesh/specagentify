import {
  type NotificationPreferences,
  notificationPreferencesSchema,
  notificationSchema,
  type NotificationType,
  pageSchema,
  unreadCountSchema,
} from '@specagentify/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { apiFetch } from '@/lib/api-client';

/** Alerts (S21): the signed-in person's own, in the active workspace. */
export const notificationKeys = {
  all: (workspaceId: string) => ['ws', workspaceId, 'notifications'] as const,
  unread: (workspaceId: string) =>
    ['ws', workspaceId, 'notifications', 'unread'] as const,
  latest: (workspaceId: string) =>
    ['ws', workspaceId, 'notifications', 'latest'] as const,
  preferences: (userId: string) => ['notification-preferences', userId] as const,
};

export const PANEL_SIZE = 20;

export function useUnreadCount() {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: notificationKeys.unread(workspaceId),
    queryFn: async ({ signal }) =>
      unreadCountSchema.parse(
        await apiFetch('/notifications/unread-count', { workspaceId, signal }),
      ).count,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

export function useLatestNotifications(enabled: boolean) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: notificationKeys.latest(workspaceId),
    enabled,
    queryFn: async ({ signal }) =>
      pageSchema(notificationSchema).parse(
        await apiFetch(`/notifications?limit=${PANEL_SIZE}`, { workspaceId, signal }),
      ).items,
  });
}

function useInvalidateNotifications() {
  const queryClient = useQueryClient();
  const workspaceId = useWorkspace().workspace.id;
  return () =>
    queryClient.invalidateQueries({ queryKey: notificationKeys.all(workspaceId) });
}

export function useMarkRead() {
  const workspaceId = useWorkspace().workspace.id;
  const invalidate = useInvalidateNotifications();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/notifications/${id}/read`, { method: 'POST', workspaceId }),
    onSettled: invalidate,
  });
}

export function useMarkAllRead() {
  const workspaceId = useWorkspace().workspace.id;
  const invalidate = useInvalidateNotifications();
  return useMutation({
    mutationFn: () =>
      apiFetch('/notifications/read-all', { method: 'POST', workspaceId }),
    onSettled: invalidate,
  });
}

export function useNotificationPreferences() {
  const { session, workspace } = useWorkspace();
  return useQuery({
    queryKey: notificationKeys.preferences(session.user.id),
    queryFn: async ({ signal }) =>
      notificationPreferencesSchema.parse(
        await apiFetch('/notification-preferences', {
          workspaceId: workspace.id,
          signal,
        }),
      ),
  });
}

export function useSetEmailPreference() {
  const { session, workspace } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ type, email }: { type: NotificationType; email: boolean }) =>
      notificationPreferencesSchema.parse(
        await apiFetch(`/notification-preferences/${type}`, {
          method: 'PUT',
          workspaceId: workspace.id,
          body: { email },
        }),
      ),
    onSuccess: (data: NotificationPreferences) =>
      queryClient.setQueryData(notificationKeys.preferences(session.user.id), data),
  });
}
