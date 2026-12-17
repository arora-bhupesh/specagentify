import { Link } from 'react-router-dom';
import { ToolSuggestions } from '@/features/enrichment/tool-suggestions';
import { ToolHooks } from '@/features/hooks/tool-hooks';
import { PolicyList } from '@/features/policies/policy-list';
import { useProject } from '@/features/projects/api';
import { CopyButton } from '@/components/copy-button';
import { formatDateTime } from '@/lib/format';
import { useToolContext } from './tool-detail-layout';

const credentialScopes: Record<string, string> = {
  'tool+environment': 'set for this tool in the default environment',
  tool: 'set for this tool',
  'project+environment': 'project-wide, default environment',
  project: 'project-wide',
};

const severityStyle: Record<string, string> = {
  critical: 'text-destructive font-semibold',
  error: 'text-destructive',
  warning: 'text-amber-700 dark:text-amber-400',
  info: 'text-muted-foreground',
};

export function ToolOverview() {
  const { slug, tool } = useToolContext();
  // Cached by the project layout above.
  const projectId = useProject(slug).data?.id;
  const wire = JSON.stringify(tool.wirePreview, null, 2);
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <div className="min-w-0 space-y-6">
        <ToolSuggestions slug={slug} tool={tool} />
        <section aria-labelledby="wire-heading" className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 id="wire-heading" className="font-medium">
              What agents receive
            </h3>
            <CopyButton value={wire} label="Copy tool definition" />
          </div>
          <p className="text-sm text-muted-foreground">
            Exactly what the MCP server returns for this tool in <code>tools/list</code>
            .
          </p>
          <pre className="max-h-[32rem] overflow-auto rounded-md border bg-muted/40 p-3 text-xs">
            <code>{wire}</code>
          </pre>
        </section>
      </div>

      <aside className="space-y-4">
        <section
          aria-labelledby="quality-heading"
          className="space-y-2 rounded-md border p-3"
        >
          <h3
            id="quality-heading"
            className="flex items-baseline justify-between font-medium"
          >
            Quality <span className="text-2xl tabular-nums">{tool.quality.score}</span>
          </h3>
          {tool.quality.findings.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No findings. Agents should pick this tool well.
            </p>
          ) : (
            <ul className="space-y-2 text-sm">
              {tool.quality.findings.map((finding, index) => (
                <li key={index}>
                  <span className={severityStyle[finding.severity]}>
                    {finding.message}
                  </span>
                  {finding.fix && (
                    <span className="block text-xs text-muted-foreground">
                      {finding.fix}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section
          aria-labelledby="tool-policies-heading"
          className="space-y-2 rounded-md border p-3"
        >
          <h3 id="tool-policies-heading" className="font-medium">
            Policies
          </h3>
          <PolicyList
            compact
            query={{ toolId: tool.id }}
            defaults={{ scope: 'TOOL', projectId, toolId: tool.id }}
            emptyText="None apply to this tool."
          />
        </section>
        <ToolHooks slug={slug} projectId={projectId} tool={tool} />
        {tool.orphanedArgDescriptions.length > 0 && (
          <p className="rounded-md border border-amber-300 p-3 text-sm dark:border-amber-800">
            Your descriptions for {tool.orphanedArgDescriptions.join(', ')} no longer
            apply: the spec removed those parameters.
          </p>
        )}
        <p className="text-sm">
          {tool.credential ? (
            <>
              Calls use the credential <strong>{tool.credential.name}</strong> (
              {credentialScopes[tool.credential.scope] ?? tool.credential.scope}).
            </>
          ) : (
            <>
              Calls go out without credentials.{' '}
              <Link className="underline" to="../../credentials">
                Add credentials
              </Link>
            </>
          )}
        </p>
        <p className="text-sm text-muted-foreground">
          {tool.source === 'MANUAL'
            ? 'Added by hand.'
            : tool.lastImport
              ? `Last imported from ${tool.lastImport.title ?? 'a spec'}${tool.lastImport.version ? ` v${tool.lastImport.version}` : ''} on ${formatDateTime(tool.lastImport.createdAt)}.`
              : 'Imported from a spec.'}
        </p>
      </aside>
    </div>
  );
}
