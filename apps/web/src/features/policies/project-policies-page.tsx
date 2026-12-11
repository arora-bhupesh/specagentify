import type {
  PolicyPreviewInput,
  PolicyTraceRow,
  ProjectDetail,
} from '@specagentify/shared';
import { CheckCircle2, XCircle } from 'lucide-react';
import { useId, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { ErrorState } from '@/components/error-state';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useApiKeys } from '@/features/api-keys/api';
import { useToolCatalog, useToolsets } from '@/features/toolsets/api';
import { usePermission } from '@/features/workspaces/workspace-context';
import { usePolicyPreview } from './api';
import { PolicyList } from './policy-list';

const selectClass =
  'h-9 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function TraceRow({ row }: { row: PolicyTraceRow }) {
  const blocks = row.effect === 'block';
  return (
    <li className="flex items-start gap-2 py-1.5 text-sm">
      {blocks ? (
        <XCircle
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-destructive"
        />
      ) : (
        <CheckCircle2
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
        />
      )}
      <div className="min-w-0">
        <span className="font-medium">{row.name}</span>
        <span className="sr-only">
          {blocks ? ' (blocks)' : row.applies ? ' (applies)' : ''}
        </span>
        <span className="block text-xs text-muted-foreground">{row.reason}</span>
      </div>
    </li>
  );
}

/** Exactly what an agent gets on connect and in `tools/list`, and the call simulator. */
function AgentView({ project }: { project: ProjectDetail }) {
  const ids = { key: useId(), toolset: useId(), tool: useId() };
  const [input, setInput] = useState<PolicyPreviewInput>({});
  const canSeeKeys =
    usePermission('apikeys:manage') || usePermission('apikeys:manage:own');
  const keys = useApiKeys(canSeeKeys);
  const toolsets = useToolsets(project.slug);
  const catalog = useToolCatalog(project.slug);
  const preview = usePolicyPreview(project.slug, input);

  const keyOptions = (keys.data ?? []).filter(
    (k) => k.status === 'active' && k.projects.some((p) => p.projectId === project.id),
  );
  const set = (patch: Partial<PolicyPreviewInput>) =>
    setInput((current) => {
      const next = { ...current, ...patch };
      for (const field of ['toolId', 'apiKeyId', 'toolsetSlug'] as const) {
        if (!next[field]) delete next[field];
      }
      return next;
    });

  const result = preview.data;
  return (
    <section aria-labelledby="agent-view-heading" className="space-y-4">
      <div>
        <h3 id="agent-view-heading" className="font-medium">
          What the agent sees
        </h3>
        <p className="text-sm text-muted-foreground">
          The same text the MCP server sends. Pick a tool to check whether a call would
          be allowed; nothing is called or counted.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1">
          <Label htmlFor={ids.key}>API key</Label>
          <select
            id={ids.key}
            className={selectClass}
            value={input.apiKeyId ?? ''}
            onChange={(e) => set({ apiKeyId: e.target.value })}
          >
            <option value="">Any key (all abilities)</option>
            {keyOptions.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor={ids.toolset}>Endpoint</Label>
          <select
            id={ids.toolset}
            className={selectClass}
            value={input.toolsetSlug ?? ''}
            onChange={(e) => set({ toolsetSlug: e.target.value })}
          >
            <option value="">Whole project</option>
            {(toolsets.data ?? []).map((t) => (
              <option key={t.id} value={t.slug}>
                Toolset: {t.name}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor={ids.tool}>Tool</Label>
          <select
            id={ids.tool}
            className={selectClass}
            value={input.toolId ?? ''}
            onChange={(e) => set({ toolId: e.target.value })}
          >
            <option value="">None</option>
            {(catalog.data?.tools ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.wireName}
              </option>
            ))}
          </select>
        </div>
      </div>

      {preview.isError ? (
        <ErrorState error={preview.error} onRetry={() => void preview.refetch()} />
      ) : !result ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2" aria-busy={preview.isFetching}>
          <div className="min-w-0 space-y-2">
            <h4 className="text-sm font-medium">Instructions on connect</h4>
            <pre className="max-h-80 overflow-auto rounded-md border bg-muted/40 p-3 text-xs whitespace-pre-wrap">
              {result.instructions}
            </pre>
            {result.overflow.instructions.length > 0 && (
              <p className="text-xs text-destructive">
                Out of room, not sent: {result.overflow.instructions.join(', ')}. Raise
                the priority of what matters most, or shorten it.
              </p>
            )}
          </div>
          {input.toolId && (
            <div className="min-w-0 space-y-3">
              <div
                role="status"
                className={
                  result.decision === 'blocked'
                    ? 'rounded-md border border-destructive p-3 text-sm'
                    : 'rounded-md border p-3 text-sm'
                }
              >
                <strong>{result.decision === 'blocked' ? 'Blocked' : 'Allowed'}</strong>
                {result.decision === 'blocked'
                  ? ': the call would be refused before it reaches your API.'
                  : ': the call would go through.'}
              </div>
              <ul className="divide-y" aria-label="Why">
                {result.trace.map((row, index) => (
                  <TraceRow key={`${row.policyId ?? row.type}-${index}`} row={row} />
                ))}
              </ul>
              {result.tool && (
                <>
                  <h4 className="text-sm font-medium">Tool description</h4>
                  <pre className="max-h-60 overflow-auto rounded-md border bg-muted/40 p-3 text-xs whitespace-pre-wrap">
                    {result.tool.description}
                  </pre>
                  {result.overflow.tool.length > 0 && (
                    <p className="text-xs text-destructive">
                      Out of room, not sent: {result.overflow.tool.join(', ')}.
                    </p>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** The project's Policies tab: what applies here, and what agents get. */
export function ProjectPoliciesPage() {
  const project = useOutletContext<ProjectDetail>();
  return (
    <div className="space-y-8">
      <section aria-labelledby="applies-heading" className="space-y-3">
        <div>
          <h3 id="applies-heading" className="font-medium">
            Policies that apply here
          </h3>
          <p className="text-sm text-muted-foreground">
            Workspace policies and this project’s own, highest priority first.
          </p>
        </div>
        <PolicyList
          compact
          query={{ projectId: project.id }}
          defaults={{ scope: 'PROJECT', projectId: project.id }}
          emptyText="No policies apply to this project yet."
        />
      </section>
      <AgentView project={project} />
    </div>
  );
}
