import {
  activityItemSchema,
  activityStatsSchema,
  dashboardSchema,
  type DemoProject,
  demoProjectSchema,
  pageSchema,
} from '@specagentify/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { apiFetch } from '@/lib/api-client';

export const dashboardKeys = {
  summary: (workspaceId: string) => ['ws', workspaceId, 'dashboard'] as const,
  stats: (workspaceId: string) =>
    ['ws', workspaceId, 'activity', 'stats', '7d'] as const,
  recentErrors: (workspaceId: string) =>
    ['ws', workspaceId, 'activity', 'recent-errors'] as const,
};

/** Checklist + "needs attention" counts. */
export function useDashboard() {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: dashboardKeys.summary(workspaceId),
    queryFn: async ({ signal }) =>
      dashboardSchema.parse(await apiFetch('/dashboard', { workspaceId, signal })),
  });
}

export function useActivityStats() {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: dashboardKeys.stats(workspaceId),
    queryFn: async ({ signal }) =>
      activityStatsSchema.parse(
        await apiFetch('/activity/stats?range=7d', { workspaceId, signal }),
      ),
  });
}

const recentPageSchema = pageSchema(activityItemSchema);

export function useRecentErrors() {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: dashboardKeys.recentErrors(workspaceId),
    queryFn: async ({ signal }) =>
      recentPageSchema.parse(
        await apiFetch('/activity?status=error&limit=5', { workspaceId, signal }),
      ).items,
  });
}

/** "Try the demo API": creates (or reuses) the demo project and imports it. */
export function useCreateDemoProject() {
  const workspaceId = useWorkspace().workspace.id;
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<DemoProject> =>
      demoProjectSchema.parse(
        await apiFetch('/onboarding/demo-project', { method: 'POST', workspaceId }),
      ),
    // Projects, operations and the checklist all changed.
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: ['ws', workspaceId] }),
  });
}
