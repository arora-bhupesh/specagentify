import {
  type McpConnectionTestResult,
  mcpConnectionTestResultSchema,
} from '@specagentify/shared';
import { useMutation } from '@tanstack/react-query';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { apiFetch } from '@/lib/api-client';

/**
 * Runs `initialize` + `tools/list` against the project, or one of its
 * toolsets, with a key (S16, S20).
 */
export function useConnectionTest(slug: string, toolsetSlug?: string) {
  const workspaceId = useWorkspace().workspace.id;
  return useMutation({
    mutationFn: async (apiKey: string): Promise<McpConnectionTestResult> =>
      mcpConnectionTestResultSchema.parse(
        await apiFetch(`/projects/${encodeURIComponent(slug)}/mcp/test`, {
          method: 'POST',
          body: { apiKey, ...(toolsetSlug ? { toolsetSlug } : {}) },
          workspaceId,
        }),
      ),
  });
}
