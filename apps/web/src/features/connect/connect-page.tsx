import type {
  CreatedApiKey,
  McpConnectionTestResult,
  ProjectDetail,
} from '@specagentify/shared';
import { CheckCircle2, KeyRound, Plug, TriangleAlert, XCircle } from 'lucide-react';
import { type FormEvent, useId, useMemo, useState } from 'react';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import { Can } from '@/components/can';
import { CopyButton } from '@/components/copy-button';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs } from '@/components/ui/tabs';
import { mcpUrl } from '@/config/env';
import { ApiKeyDialog } from '@/features/api-keys/api-key-dialog';
import { ShowKeyDialog } from '@/features/api-keys/show-key-dialog';
import { useProjects } from '@/features/projects/api';
import { useToolsets } from '@/features/toolsets/api';
import { describeError } from '@/lib/error-actions';
import { useConnectionTest } from './api';
import { clientConfigs, KEY_PLACEHOLDER } from './client-configs';

type ProjectRef = { id: string; slug: string; name: string };

const selectClass =
  'h-9 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** `/connect`: pick a project, then the same panel as the project tab. */
export function ConnectPage() {
  const [params, setParams] = useSearchParams();
  const projects = useProjects();
  const id = useId();
  const list = projects.data?.pages.flatMap((page) => page.items) ?? [];
  const wanted = params.get('project');
  const project = list.find((p) => p.slug === wanted) ?? list[0];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Connect an agent"
        description="Give Claude, Cursor or VS Code your project’s tools over MCP."
      />
      {projects.isPending ? (
        <Skeleton className="h-48 w-full" aria-label="Loading projects" />
      ) : projects.isError ? (
        <ErrorState error={projects.error} onRetry={() => void projects.refetch()} />
      ) : !project ? (
        <EmptyState
          icon={Plug}
          title="No projects yet"
          description="Agents connect to a project’s tools. Create a project and import its API first."
          action={
            <Button asChild>
              <Link to="/projects?new=1">Create a project</Link>
            </Button>
          }
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor={id}>Project</Label>
            <select
              id={id}
              className={selectClass}
              value={project.slug}
              onChange={(e) =>
                setParams({ project: e.target.value }, { replace: true })
              }
            >
              {list.map((p) => (
                <option key={p.id} value={p.slug}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          {/* Remount per project: a key created for one never shows for another. */}
          <ConnectPanel key={project.id} project={project} />
        </>
      )}
    </div>
  );
}

/** The project tab: `/projects/:slug/connect`. */
export function ProjectConnectPage() {
  const project = useOutletContext<ProjectDetail>();
  return <ConnectPanel key={project.id} project={project} />;
}

type ToolsetRef = { id: string; slug: string; name: string };

/**
 * One project's connection, for all its tools or one toolset (S20). The panel
 * remounts per choice, so a key made for one endpoint never fills another's
 * configs.
 */
export function ConnectPanel({ project }: { project: ProjectRef }) {
  const toolsets = useToolsets(project.slug);
  const [toolsetSlug, setToolsetSlug] = useState('');
  const toolset = toolsets.data?.find((t) => t.slug === toolsetSlug) ?? null;
  const selectId = useId();
  return (
    <div className="space-y-4">
      {(toolsets.data?.length ?? 0) > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor={selectId}>Connect to</Label>
          <select
            id={selectId}
            className={selectClass}
            value={toolset?.slug ?? ''}
            onChange={(e) => setToolsetSlug(e.target.value)}
          >
            <option value="">All tools of {project.name}</option>
            {toolsets.data!.map((t) => (
              <option key={t.id} value={t.slug}>
                Toolset: {t.name} ({t.memberCount})
              </option>
            ))}
          </select>
        </div>
      )}
      <EndpointPanel key={toolset?.id ?? 'all'} project={project} toolset={toolset} />
    </div>
  );
}

/**
 * Endpoint, key, client configs and the connection test for one endpoint.
 * A key created here stays in this component's memory only: the page shows
 * placeholders, and copy buttons put the real key in the clipboard.
 */
function EndpointPanel({
  project,
  toolset,
}: {
  project: ProjectRef;
  toolset: ToolsetRef | null;
}) {
  const url = mcpUrl(project.slug, toolset?.slug);
  const serverName = toolset ? `${project.slug}-${toolset.slug}` : project.slug;
  const [dialogOpen, setDialogOpen] = useState(false);
  const [shown, setShown] = useState<CreatedApiKey | null>(null);
  const [newKey, setNewKey] = useState<{ name: string; secret: string } | null>(null);
  const [client, setClient] = useState('claude-code');

  const displayed = useMemo(
    () => (url ? clientConfigs({ name: serverName, url, apiKey: null }) : []),
    [serverName, url],
  );
  const withKey = useMemo(
    () =>
      url && newKey
        ? clientConfigs({ name: serverName, url, apiKey: newKey.secret })
        : displayed,
    [serverName, url, newKey, displayed],
  );

  return (
    <div className="grid min-w-0 gap-6 lg:grid-cols-3">
      <div className="min-w-0 space-y-6 lg:col-span-2">
        <Card>
          <CardHeader>
            <CardTitle as="h2" className="text-base">
              1. MCP endpoint
            </CardTitle>
          </CardHeader>
          <CardContent>
            {url ? (
              <div className="flex gap-2">
                <code className="block min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-md bg-muted p-2 text-sm">
                  {url}
                </code>
                <CopyButton value={url} label="Copy MCP URL" />
              </div>
            ) : (
              <p className="flex items-start gap-2 text-sm text-muted-foreground">
                <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                The public API address isn’t configured on this site, so the MCP URL
                can’t be shown. Ask an operator to set VITE_PUBLIC_API_URL.
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle as="h2" className="text-base">
              2. API key
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {newKey ? (
              <p className="flex items-start gap-2">
                <KeyRound aria-hidden className="mt-0.5 size-4 shrink-0" />
                <span>
                  Using your new key <strong>{newKey.name}</strong>. The copy buttons
                  below include it; it’s forgotten when you leave this page.
                </span>
              </p>
            ) : (
              <p className="text-muted-foreground">
                Agents authenticate with an API key. The configs below show{' '}
                <code>{KEY_PLACEHOLDER}</code>: replace it with your key, or create one
                here and the copy buttons will fill it in.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Can permission="apikeys:manage:own">
                <Button size="sm" onClick={() => setDialogOpen(true)}>
                  {toolset
                    ? 'Create a key for this toolset'
                    : 'Create a key for this project'}
                </Button>
              </Can>
              <Button size="sm" variant="outline" asChild>
                <Link to="/api-keys">Manage keys</Link>
              </Button>
            </div>
          </CardContent>
        </Card>

        {url && (
          <Card>
            <CardHeader>
              <CardTitle as="h2" className="text-base">
                3. Add it to your client
              </CardTitle>
            </CardHeader>
            <CardContent>
              <Tabs
                label="AI client"
                value={client}
                onValueChange={setClient}
                items={displayed.map((config, index) => ({
                  id: config.id,
                  label: config.label,
                  content: (
                    <div className="space-y-2">
                      <p className="text-sm text-muted-foreground">{config.where}</p>
                      <pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 font-mono text-xs">
                        {config.text}
                      </pre>
                      <CopyButton
                        size="sm"
                        value={withKey[index]!.text}
                        label={
                          newKey && config.id !== 'vscode'
                            ? 'Copy with your new key'
                            : 'Copy'
                        }
                      />
                    </div>
                  ),
                }))}
              />
            </CardContent>
          </Card>
        )}
      </div>

      <ConnectionTest slug={project.slug} toolsetSlug={toolset?.slug} newKey={newKey} />

      {dialogOpen && (
        <ApiKeyDialog
          apiKey={null}
          open
          initialProjectIds={[project.id]}
          initialToolsetIds={toolset ? [toolset.id] : null}
          onOpenChange={setDialogOpen}
          onCreated={(created) => {
            setDialogOpen(false);
            setShown(created);
          }}
        />
      )}
      {shown && (
        <ShowKeyDialog
          name={shown.apiKey.name}
          secret={shown.key}
          onDone={() => {
            setNewKey({ name: shown.apiKey.name, secret: shown.key });
            setShown(null);
          }}
        />
      )}
    </div>
  );
}

const FIX_LINKS: Partial<Record<string, { to: string; label: string }>> = {
  KEY_INVALID: { to: '/api-keys', label: 'Open API keys' },
  KEY_REVOKED: { to: '/api-keys', label: 'Open API keys' },
  KEY_EXPIRED: { to: '/api-keys', label: 'Open API keys' },
  KEY_UNUSABLE: { to: '/api-keys', label: 'Open API keys' },
  KEY_NOT_FOR_PROJECT: { to: '/api-keys', label: 'Edit the key' },
  KEY_NOT_FOR_TOOLSET: { to: '/api-keys', label: 'Edit the key' },
  MISSING_CAPABILITY: { to: '/api-keys', label: 'Edit the key' },
};

function ConnectionTest({
  slug,
  toolsetSlug,
  newKey,
}: {
  slug: string;
  toolsetSlug?: string;
  newKey: { name: string; secret: string } | null;
}) {
  const test = useConnectionTest(slug, toolsetSlug);
  const inputId = useId();

  // Uncontrolled: the pasted key is never mirrored into React state or the DOM.
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get('apiKey');
    if (typeof value === 'string' && value.trim()) test.mutate(value.trim());
  };

  return (
    <Card className="h-fit">
      <CardHeader>
        <CardTitle as="h2" className="text-base">
          4. Test the connection
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <p className="text-muted-foreground">
          The server connects to this {toolsetSlug ? 'toolset’s' : 'project’s'} MCP
          endpoint with the key, like your client will, and lists the tools.
        </p>
        {newKey && (
          <Button
            className="w-full"
            disabled={test.isPending}
            onClick={() => test.mutate(newKey.secret)}
          >
            Test with your new key
          </Button>
        )}
        <form className="space-y-2" onSubmit={submit}>
          <Label htmlFor={inputId}>{newKey ? 'Or paste another key' : 'API key'}</Label>
          <Input
            id={inputId}
            name="apiKey"
            type="password"
            autoComplete="off"
            placeholder="sa_live_…"
            className="font-mono"
          />
          <Button
            type="submit"
            variant={newKey ? 'outline' : 'default'}
            className="w-full"
            disabled={test.isPending}
          >
            {test.isPending ? 'Testing…' : 'Test connection'}
          </Button>
        </form>
        <div aria-live="polite">
          {test.isError && <TestError error={test.error} />}
          {test.data && <TestResult result={test.data} />}
        </div>
      </CardContent>
    </Card>
  );
}

function TestResult({ result }: { result: McpConnectionTestResult }) {
  if (result.ok) {
    return (
      <div className="space-y-1 rounded-md border border-emerald-600/40 bg-emerald-50 p-3 dark:bg-emerald-950/40">
        <p className="flex items-center gap-2 font-medium">
          <CheckCircle2
            aria-hidden
            className="size-4 text-emerald-700 dark:text-emerald-400"
          />
          Connected: {result.toolCount} {result.toolCount === 1 ? 'tool' : 'tools'}{' '}
          available
        </p>
        <p className="text-xs text-muted-foreground">
          {result.serverName} · MCP {result.protocolVersion} · {result.durationMs} ms
        </p>
      </div>
    );
  }
  const fix = FIX_LINKS[result.code];
  return (
    <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3">
      <p className="flex items-start gap-2 font-medium">
        <XCircle aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
        Couldn’t connect
      </p>
      <p>{result.message}</p>
      {fix && (
        <Button size="sm" variant="outline" asChild>
          <Link to={fix.to}>{fix.label}</Link>
        </Button>
      )}
    </div>
  );
}

function TestError({ error }: { error: Error }) {
  const described = describeError(error);
  return (
    <p role="alert" className="text-destructive">
      {described.description ?? described.title}
    </p>
  );
}
