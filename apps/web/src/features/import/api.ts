import {
  type CommitImportInput,
  type ImportPreview,
  importPreviewSchema,
  type ImportSource,
  type Operation,
  operationSchema,
  presignUploadResponseSchema,
  specImportSchema,
} from '@specagentify/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { apiFetch } from '@/lib/api-client';

const importsPath = (slug: string) => `/projects/${encodeURIComponent(slug)}/imports`;

export const importKeys = {
  history: (workspaceId: string, slug: string) =>
    ['ws', workspaceId, 'projects', 'detail', slug, 'imports'] as const,
};

/** Browsers often leave YAML untyped; the presign allowlist needs a type. */
export function contentTypeFor(file: File): string {
  if (file.type === 'application/json' || /\.json$/i.test(file.name))
    return 'application/json';
  if (/\.ya?ml$/i.test(file.name)) return 'application/yaml';
  return 'text/plain';
}

/** What the paste box looks like, for an instant hint (the server decides). */
export function detectSpecFormat(text: string): {
  format: 'JSON' | 'YAML' | null;
  flavor: string | null;
} {
  const trimmed = text.trimStart();
  if (!trimmed) return { format: null, flavor: null };
  const format = trimmed.startsWith('{') ? 'JSON' : 'YAML';
  const openapi = /["']?openapi["']?\s*:\s*["']?(3\.\d+(?:\.\d+)?)/.exec(text);
  if (openapi) return { format, flavor: `OpenAPI ${openapi[1]}` };
  if (/["']?swagger["']?\s*:\s*["']?2\.0/.test(text))
    return { format, flavor: 'Swagger 2.0' };
  return { format, flavor: null };
}

/** Presign, then PUT the file straight to object storage. Returns the key. */
export function useUploadSpec() {
  const workspaceId = useWorkspace().workspace.id;
  return useMutation({
    mutationFn: async (file: File): Promise<string> => {
      const contentType = contentTypeFor(file);
      const presign = presignUploadResponseSchema.parse(
        await apiFetch('/storage/presign-upload', {
          method: 'POST',
          body: { filename: file.name.slice(0, 255), contentType },
          workspaceId,
        }),
      );
      const response = await fetch(presign.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': contentType },
        body: file,
      });
      if (!response.ok) throw new Error(`Upload failed (HTTP ${response.status})`);
      return presign.key;
    },
  });
}

export function usePreviewImport(slug: string) {
  const workspaceId = useWorkspace().workspace.id;
  return useMutation({
    mutationFn: async (source: ImportSource): Promise<ImportPreview> =>
      importPreviewSchema.parse(
        await apiFetch(`${importsPath(slug)}/preview`, {
          method: 'POST',
          body: { source },
          workspaceId,
        }),
      ),
  });
}

export function useCommitImport(slug: string) {
  const workspaceId = useWorkspace().workspace.id;
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      previewId: string;
      body: CommitImportInput;
    }): Promise<Operation> =>
      operationSchema.parse(
        await apiFetch(`${importsPath(slug)}/${input.previewId}/commit`, {
          method: 'POST',
          body: input.body,
          workspaceId,
          headers: { 'Idempotency-Key': crypto.randomUUID() },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ['ws', workspaceId, 'operations'],
      });
      void queryClient.invalidateQueries({
        queryKey: importKeys.history(workspaceId, slug),
      });
    },
  });
}

export function useImportHistory(slug: string) {
  const workspaceId = useWorkspace().workspace.id;
  return useQuery({
    queryKey: importKeys.history(workspaceId, slug),
    queryFn: async ({ signal }) =>
      z
        .object({ items: z.array(specImportSchema) })
        .parse(await apiFetch(importsPath(slug), { workspaceId, signal })).items,
  });
}
