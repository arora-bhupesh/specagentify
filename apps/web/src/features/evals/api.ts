import {
  type CreateEvalSuiteInput,
  evalEstimateSchema,
  evalOverviewSchema,
  type EvalRun,
  evalRunDetailSchema,
  evalRunSchema,
  evalStartedSchema,
  evalSuiteSchema,
  type StartEvalRunInput,
  type UpdateEvalSuiteInput,
} from '@specagentify/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import {
  ACTIVE_POLL_MS,
  operationKeys,
  useLatestOperation,
} from '@/features/operations/api';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { apiFetch } from '@/lib/api-client';

const evalsPath = (slug: string) => `/projects/${encodeURIComponent(slug)}/evals`;

const evalKeys = {
  all: (workspaceId: string, slug: string) =>
    ['ws', workspaceId, 'evals', slug] as const,
  of: (workspaceId: string, slug: string, ...rest: unknown[]) =>
    [...evalKeys.all(workspaceId, slug), ...rest] as const,
};

const runListSchema = z.array(evalRunSchema);

export const isRunActive = (run: Pick<EvalRun, 'status'>): boolean =>
  run.status === 'QUEUED' || run.status === 'RUNNING';

export function useEvalOverview(slug: string) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: evalKeys.of(workspaceId, slug, 'overview'),
    queryFn: async ({ signal }) =>
      evalOverviewSchema.parse(
        await apiFetch(evalsPath(slug), { workspaceId, signal }),
      ),
    refetchInterval: ({ state }) =>
      state.data?.suites.some(({ lastRun }) => lastRun && isRunActive(lastRun))
        ? ACTIVE_POLL_MS
        : false,
  });
}

/** Runs and starter tasks alike; results load when it finishes. */
export function useLatestEvalJob(slug: string) {
  const refresh = useRefreshEvals(slug);
  return useLatestOperation(
    { type: 'EVAL_RUN', projectSlug: slug },
    false,
    () => void refresh(),
  );
}

export function useEvalSuite(slug: string, suiteId: string | undefined) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: evalKeys.of(workspaceId, slug, 'suite', suiteId),
    enabled: suiteId !== undefined,
    queryFn: async ({ signal }) =>
      evalSuiteSchema.parse(
        await apiFetch(`${evalsPath(slug)}/suites/${encodeURIComponent(suiteId!)}`, {
          workspaceId,
          signal,
        }),
      ),
  });
}

export function useEvalRuns(slug: string, suiteId: string) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: evalKeys.of(workspaceId, slug, 'suite', suiteId, 'runs'),
    queryFn: async ({ signal }) =>
      runListSchema.parse(
        await apiFetch(
          `${evalsPath(slug)}/suites/${encodeURIComponent(suiteId)}/runs`,
          { workspaceId, signal },
        ),
      ),
    refetchInterval: ({ state }) =>
      state.data?.some(isRunActive) ? ACTIVE_POLL_MS : false,
  });
}

export function useEvalRun(slug: string, runId: string) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: evalKeys.of(workspaceId, slug, 'run', runId),
    queryFn: async ({ signal }) =>
      evalRunDetailSchema.parse(
        await apiFetch(`${evalsPath(slug)}/runs/${encodeURIComponent(runId)}`, {
          workspaceId,
          signal,
        }),
      ),
    refetchInterval: ({ state }) =>
      state.data && isRunActive(state.data) ? ACTIVE_POLL_MS : false,
  });
}

export function useEvalEstimate(
  slug: string,
  suiteId: string,
  options: { toolsetId: string | undefined; quality: boolean },
) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: evalKeys.of(workspaceId, slug, 'suite', suiteId, 'estimate', options),
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ quality: String(options.quality) });
      if (options.toolsetId) params.set('toolsetId', options.toolsetId);
      return evalEstimateSchema.parse(
        await apiFetch(
          `${evalsPath(slug)}/suites/${encodeURIComponent(suiteId)}/estimate?${params.toString()}`,
          { workspaceId, signal },
        ),
      );
    },
  });
}

function useRefreshEvals(slug: string) {
  const workspaceId = useWorkspace().workspace.id;
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({ queryKey: evalKeys.all(workspaceId, slug) });
}

/** Saves a suite: `id` and `version` for an existing one. */
export function useSaveSuite(slug: string, suiteId: string | undefined) {
  const workspaceId = useWorkspace().workspace.id;
  const refresh = useRefreshEvals(slug);
  return useMutation({
    mutationFn: async (body: CreateEvalSuiteInput | UpdateEvalSuiteInput) =>
      evalSuiteSchema.parse(
        await apiFetch(
          `${evalsPath(slug)}/suites${suiteId ? `/${encodeURIComponent(suiteId)}` : ''}`,
          { method: suiteId ? 'PUT' : 'POST', body, workspaceId },
        ),
      ),
    onSuccess: refresh,
  });
}

export function useDeleteSuite(slug: string) {
  const workspaceId = useWorkspace().workspace.id;
  const refresh = useRefreshEvals(slug);
  return useMutation({
    mutationFn: (suiteId: string) =>
      apiFetch(`${evalsPath(slug)}/suites/${encodeURIComponent(suiteId)}`, {
        method: 'DELETE',
        workspaceId,
      }),
    onSuccess: () => void refresh(),
  });
}

/** Starts a job and shows it: a run of a suite, or writing starter tasks. */
function useStart<Input>(
  slug: string,
  request: (input: Input) => { path: string; body?: object },
) {
  const workspaceId = useWorkspace().workspace.id;
  const queryClient = useQueryClient();
  const refresh = useRefreshEvals(slug);
  return useMutation({
    mutationFn: async (input: Input) => {
      const { path, body } = request(input);
      return evalStartedSchema.parse(
        await apiFetch(`${evalsPath(slug)}${path}`, {
          method: 'POST',
          workspaceId,
          ...(body ? { body } : {}),
        }),
      );
    },
    onSettled: () => {
      void refresh();
      void queryClient.invalidateQueries({
        queryKey: [...operationKeys.all(workspaceId), 'list'],
      });
    },
  });
}

export const useStartRun = (slug: string, suiteId: string) =>
  useStart(slug, (body: StartEvalRunInput) => ({
    path: `/suites/${encodeURIComponent(suiteId)}/runs`,
    body,
  }));

export const useWriteStarterTasks = (slug: string) =>
  useStart<void>(slug, () => ({ path: '/starter' }));
