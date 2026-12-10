import {
  type McpConnectionTestResult,
  mcpConnectionTestResultSchema,
} from '@specagentify/shared';
import { useMutation } from '@tanstack/react-query';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { apiFetch } from '@/lib/api-client';

/** Runs `initialize` + `tools/list` against the project with a key (S16). */
export function useConnectionTest(slug: string) {
  const workspaceId = useWorkspace().workspace.id;
  return useMutation({
    mutationFn: async (apiKey: string): Promise<McpConnectionTestResult> =>
      mcpConnectionTestResultSchema.parse(
        await apiFetch(`/projects/${encodeURIComponent(slug)}/mcp/test`, {
          method: 'POST',
          body: { apiKey },
          workspaceId,
        }),
      ),
  });
}
