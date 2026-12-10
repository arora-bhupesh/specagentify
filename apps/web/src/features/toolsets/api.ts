import {
  type CreateToolsetInput,
  type Toolset,
  type ToolsetPreviewInput,
  type ToolsetPreviewResult,
  toolsetPreviewResultSchema,
  toolsetSchema,
  type UpdateToolsetInput,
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

export const toolsetKeys = {
  all: (workspaceId: string, slug: string) =>
    ['ws', workspaceId, 'toolsets', slug] as const,
  detail: (workspaceId: string, slug: string, toolsetSlug: string) =>
    ['ws', workspaceId, 'toolsets', slug, 'detail', toolsetSlug] as const,
  preview: (workspaceId: string, slug: string, input: ToolsetPreviewInput) =>
    ['ws', workspaceId, 'toolsets', slug, 'preview', input] as const,
};

const base = (slug: string) => `/projects/${encodeURIComponent(slug)}/toolsets`;
const listSchema = z.array(toolsetSchema);

export function useToolsets(slug: string, enabled = true) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: toolsetKeys.all(workspaceId, slug),
    enabled,
    queryFn: async ({ signal }) =>
      listSchema.parse(await apiFetch(base(slug), { workspaceId, signal })),
  });
}

export function useToolset(slug: string, toolsetSlug: string | undefined) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: toolsetKeys.detail(workspaceId, slug, toolsetSlug ?? ''),
    enabled: toolsetSlug !== undefined,
    queryFn: async ({ signal }) =>
      toolsetSchema.parse(
        await apiFetch(`${base(slug)}/${encodeURIComponent(toolsetSlug!)}`, {
          workspaceId,
          signal,
        }),
      ),
  });
}

async function preview(
  slug: string,
  input: ToolsetPreviewInput,
  workspaceId: string,
  signal: AbortSignal,
): Promise<ToolsetPreviewResult> {
  return toolsetPreviewResultSchema.parse(
    await apiFetch(`${base(slug)}/preview`, {
      method: 'POST',
      body: input,
      workspaceId,
      signal,
    }),
  );
}

/** Exactly what a toolset with these rules and picks would serve. */
export function useToolsetPreview(slug: string, input: ToolsetPreviewInput) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: toolsetKeys.preview(workspaceId, slug, input),
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => preview(slug, input, workspaceId, signal),
  });
}

/** Every enabled tool of the project (a match-all preview), for picking. */
export function useToolCatalog(slug: string) {
  return useToolsetPreview(slug, { rules: [{ type: 'nameGlob', pattern: '*' }] });
}

function useInvalidate(slug: string) {
  const workspaceId = useWorkspace().workspace.id;
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({ queryKey: toolsetKeys.all(workspaceId, slug) });
}

export function useCreateToolset(slug: string) {
  const workspaceId = useWorkspace().workspace.id;
  const invalidate = useInvalidate(slug);
  return useMutation({
    mutationFn: async (body: CreateToolsetInput): Promise<Toolset> =>
      toolsetSchema.parse(
        await apiFetch(base(slug), { method: 'POST', body, workspaceId }),
      ),
    onSuccess: () => void invalidate(),
  });
}

export function useUpdateToolset(slug: string, toolsetSlug: string) {
  const workspaceId = useWorkspace().workspace.id;
  const invalidate = useInvalidate(slug);
  return useMutation({
    mutationFn: async (body: UpdateToolsetInput): Promise<Toolset> =>
      toolsetSchema.parse(
        await apiFetch(`${base(slug)}/${encodeURIComponent(toolsetSlug)}`, {
          method: 'PATCH',
          body,
          workspaceId,
        }),
      ),
    onSuccess: () => void invalidate(),
  });
}

export function useDeleteToolset(slug: string) {
  const workspaceId = useWorkspace().workspace.id;
  const invalidate = useInvalidate(slug);
  return useMutation({
    mutationFn: async (toolsetSlug: string): Promise<void> => {
      await apiFetch(`${base(slug)}/${encodeURIComponent(toolsetSlug)}`, {
        method: 'DELETE',
        workspaceId,
      });
    },
    onSuccess: () => void invalidate(),
  });
}
