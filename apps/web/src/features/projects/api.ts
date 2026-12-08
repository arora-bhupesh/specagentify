import {
  type ChangeProjectSlugInput,
  type CreateEnvironmentInput,
  type CreateProjectInput,
  type Environment,
  environmentSchema,
  pageSchema,
  type Project,
  type ProjectDetail,
  projectDetailSchema,
  projectSchema,
  type UpdateEnvironmentInput,
  type UpdateProjectInput,
} from '@specagentify/shared';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { z } from 'zod';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { apiFetch } from '@/lib/api-client';

/** Every key starts with the workspace id: switching never shows stale data. */
export const projectKeys = {
  all: (workspaceId: string) => ['ws', workspaceId, 'projects'] as const,
  list: (workspaceId: string, q: string) =>
    ['ws', workspaceId, 'projects', 'list', q] as const,
  trash: (workspaceId: string) => ['ws', workspaceId, 'projects', 'trash'] as const,
  detail: (workspaceId: string, slug: string) =>
    ['ws', workspaceId, 'projects', 'detail', slug] as const,
};

const projectPageSchema = pageSchema(projectSchema);
const trashSchema = z.object({ items: z.array(projectSchema) });

function useWorkspaceId(): string {
  return useWorkspace().workspace.id;
}

export function useProjects(q = '') {
  const workspaceId = useWorkspaceId();
  return useInfiniteQuery({
    queryKey: projectKeys.list(workspaceId, q),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: '50' });
      if (q) params.set('q', q);
      if (pageParam) params.set('cursor', pageParam);
      return projectPageSchema.parse(
        await apiFetch(`/projects?${params.toString()}`, { workspaceId, signal }),
      );
    },
    getNextPageParam: (last) => last.nextCursor,
  });
}

export function useTrash() {
  const workspaceId = useWorkspaceId();
  return useQuery({
    queryKey: projectKeys.trash(workspaceId),
    queryFn: async ({ signal }) =>
      trashSchema.parse(await apiFetch('/projects/trash', { workspaceId, signal }))
        .items,
  });
}

export function useProject(slug: string) {
  const workspaceId = useWorkspaceId();
  return useQuery({
    queryKey: projectKeys.detail(workspaceId, slug),
    queryFn: async ({ signal }) =>
      projectDetailSchema.parse(
        await apiFetch(`/projects/${encodeURIComponent(slug)}`, {
          workspaceId,
          signal,
        }),
      ),
  });
}

/** Invalidate lists and (optionally) seed the detail cache. */
function useProjectCache() {
  const queryClient = useQueryClient();
  const workspaceId = useWorkspaceId();
  return {
    workspaceId,
    put(project: ProjectDetail) {
      queryClient.setQueryData(projectKeys.detail(workspaceId, project.slug), project);
    },
    drop(slug: string) {
      queryClient.removeQueries({ queryKey: projectKeys.detail(workspaceId, slug) });
    },
    invalidateLists() {
      return Promise.all([
        queryClient.invalidateQueries({
          queryKey: [...projectKeys.all(workspaceId), 'list'],
        }),
        queryClient.invalidateQueries({ queryKey: projectKeys.trash(workspaceId) }),
      ]);
    },
  };
}

export function useCreateProject() {
  const cache = useProjectCache();
  return useMutation({
    mutationFn: async (input: CreateProjectInput) =>
      projectDetailSchema.parse(
        await apiFetch('/projects', {
          method: 'POST',
          body: input,
          workspaceId: cache.workspaceId,
          // Safe to retry a create after a network blip without duplicates.
          headers: { 'Idempotency-Key': crypto.randomUUID() },
        }),
      ),
    onSuccess: (project) => {
      cache.put(project);
      void cache.invalidateLists();
    },
  });
}

export function useUpdateProject(slug: string) {
  const cache = useProjectCache();
  return useMutation({
    mutationFn: async (input: UpdateProjectInput) =>
      projectDetailSchema.parse(
        await apiFetch(`/projects/${encodeURIComponent(slug)}`, {
          method: 'PATCH',
          body: input,
          workspaceId: cache.workspaceId,
        }),
      ),
    onSuccess: (project) => {
      cache.put(project);
      void cache.invalidateLists();
    },
  });
}

export function useChangeProjectSlug(slug: string) {
  const cache = useProjectCache();
  return useMutation({
    mutationFn: async (input: ChangeProjectSlugInput) =>
      projectDetailSchema.parse(
        await apiFetch(`/projects/${encodeURIComponent(slug)}/change-slug`, {
          method: 'POST',
          body: input,
          workspaceId: cache.workspaceId,
        }),
      ),
    onSuccess: (project) => {
      cache.drop(slug);
      cache.put(project);
      void cache.invalidateLists();
    },
  });
}

export function useDeleteProject() {
  const cache = useProjectCache();
  return useMutation({
    mutationFn: async (slug: string): Promise<Project> =>
      projectSchema.parse(
        await apiFetch(`/projects/${encodeURIComponent(slug)}`, {
          method: 'DELETE',
          workspaceId: cache.workspaceId,
        }),
      ),
    onSuccess: (project) => {
      cache.drop(project.slug);
      void cache.invalidateLists();
    },
  });
}

export function useRestoreProject() {
  const cache = useProjectCache();
  return useMutation({
    mutationFn: async (slug: string) =>
      projectDetailSchema.parse(
        await apiFetch(`/projects/${encodeURIComponent(slug)}/restore`, {
          method: 'POST',
          workspaceId: cache.workspaceId,
        }),
      ),
    onSuccess: (project) => {
      cache.put(project);
      void cache.invalidateLists();
    },
  });
}

/* ------------------------------------------------------------ environments */

function useEnvironmentMutation<TVariables>(
  slug: string,
  request: (variables: TVariables, workspaceId: string) => Promise<unknown>,
) {
  const queryClient = useQueryClient();
  const workspaceId = useWorkspaceId();
  return useMutation({
    mutationFn: (variables: TVariables) => request(variables, workspaceId),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: projectKeys.detail(workspaceId, slug),
        }),
        queryClient.invalidateQueries({
          queryKey: [...projectKeys.all(workspaceId), 'list'],
        }),
      ]),
  });
}

const environmentsPath = (slug: string) =>
  `/projects/${encodeURIComponent(slug)}/environments`;

export function useCreateEnvironment(slug: string) {
  return useEnvironmentMutation(
    slug,
    async (input: CreateEnvironmentInput, workspaceId): Promise<Environment> =>
      environmentSchema.parse(
        await apiFetch(environmentsPath(slug), {
          method: 'POST',
          body: input,
          workspaceId,
        }),
      ),
  );
}

export function useUpdateEnvironment(slug: string) {
  return useEnvironmentMutation(
    slug,
    async (
      { id, input }: { id: string; input: UpdateEnvironmentInput },
      workspaceId,
    ): Promise<Environment> =>
      environmentSchema.parse(
        await apiFetch(`${environmentsPath(slug)}/${id}`, {
          method: 'PATCH',
          body: input,
          workspaceId,
        }),
      ),
  );
}

export function useDeleteEnvironment(slug: string) {
  return useEnvironmentMutation(slug, async (id: string, workspaceId) => {
    await apiFetch(`${environmentsPath(slug)}/${id}`, {
      method: 'DELETE',
      workspaceId,
    });
  });
}
