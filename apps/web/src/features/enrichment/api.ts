import {
  type DecideProposalsInput,
  enrichmentProposalSchema,
  enrichmentRunSchema,
  enrichmentStatusSchema,
  pageSchema,
  proposalDecisionSchema,
  type ProposalStatus,
  type RunEnrichmentInput,
} from '@specagentify/shared';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { operationKeys, useLatestOperation } from '@/features/operations/api';
import { toolKeys } from '@/features/tools/api';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { apiFetch } from '@/lib/api-client';

const enrichmentPath = (slug: string) =>
  `/projects/${encodeURIComponent(slug)}/enrichment`;

const enrichmentKeys = {
  all: (workspaceId: string, slug: string) =>
    ['ws', workspaceId, 'projects', 'detail', slug, 'enrichment'] as const,
  status: (workspaceId: string, slug: string) =>
    [...enrichmentKeys.all(workspaceId, slug), 'status'] as const,
  proposals: (workspaceId: string, slug: string, status: string, toolId?: string) =>
    [...enrichmentKeys.all(workspaceId, slug), 'proposals', status, toolId] as const,
};

const proposalPageSchema = pageSchema(enrichmentProposalSchema);

export function useEnrichmentStatus(slug: string) {
  const workspaceId = useWorkspace().workspace.id;
  const query = useQuery({
    queryKey: enrichmentKeys.status(workspaceId, slug),
    queryFn: async ({ signal }) =>
      enrichmentStatusSchema.parse(
        await apiFetch(enrichmentPath(slug), { workspaceId, signal }),
      ),
  });
  return {
    ...query,
    /** There is a provider and the workspace allowed it. */
    usable: Boolean(query.data?.configured && query.data.enabled),
  };
}

export function useProposals(slug: string, status: ProposalStatus, toolId?: string) {
  const workspaceId = useWorkspace().workspace.id;
  return useInfiniteQuery({
    queryKey: enrichmentKeys.proposals(workspaceId, slug, status, toolId),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: '100', status });
      if (toolId) params.set('toolId', toolId);
      if (pageParam) params.set('cursor', pageParam);
      return proposalPageSchema.parse(
        await apiFetch(`${enrichmentPath(slug)}/proposals?${params.toString()}`, {
          workspaceId,
          signal,
        }),
      );
    },
    getNextPageParam: (last) => last.nextCursor,
  });
}

/** Suggestions, budget and the tools they change. */
function useRefreshSuggestions(slug: string) {
  const workspaceId = useWorkspace().workspace.id;
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({
      queryKey: enrichmentKeys.all(workspaceId, slug),
    });
    void queryClient.invalidateQueries({ queryKey: toolKeys.all(workspaceId, slug) });
  };
}

export function useDecideProposals(slug: string) {
  const workspaceId = useWorkspace().workspace.id;
  const refresh = useRefreshSuggestions(slug);
  return useMutation({
    mutationFn: async (input: DecideProposalsInput) =>
      proposalDecisionSchema.parse(
        await apiFetch(`${enrichmentPath(slug)}/proposals/decide`, {
          method: 'POST',
          body: input,
          workspaceId,
        }),
      ),
    onSettled: refresh,
  });
}

export function useRunEnrichment(slug: string) {
  const workspaceId = useWorkspace().workspace.id;
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: RunEnrichmentInput) =>
      enrichmentRunSchema.parse(
        await apiFetch(`${enrichmentPath(slug)}/runs`, {
          method: 'POST',
          body: input,
          workspaceId,
        }),
      ),
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: [...operationKeys.all(workspaceId), 'list'],
      }),
  });
}

/** An import starts runs on its own, so look for new ones now and then. */
const IDLE_POLL_MS = 10_000;

/** The project's latest AI run, live; its results load when it finishes. */
export function useLatestRun(slug: string) {
  return useLatestOperation(
    { type: 'SCHEMA_ENRICHMENT', projectSlug: slug },
    IDLE_POLL_MS,
    useRefreshSuggestions(slug),
  );
}
