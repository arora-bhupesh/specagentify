import type { ProjectDetail } from '@specagentify/shared';
import { FileCode2, Globe, Plug, Settings, Wrench } from 'lucide-react';
import { Link, useOutletContext } from 'react-router-dom';
import { CopyButton } from '@/components/copy-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { mcpUrl } from '@/config/env';
import { formatRelative } from '@/lib/format';

export function ProjectOverviewPage() {
  const project = useOutletContext<ProjectDetail>();

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-2">
        <ConnectCard slug={project.slug} />
      </div>
      <Card>
        <CardHeader>
          <CardTitle as="h2" className="text-base">
            Environments
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {project.environments.length === 0 ? (
            <div className="space-y-3">
              <p className="text-muted-foreground">
                Add a base URL so agents know where to send requests.
              </p>
              <Button variant="outline" size="sm" asChild>
                <Link to="settings#environments">
                  <Globe aria-hidden /> Add a base URL
                </Link>
              </Button>
            </div>
          ) : (
            <ul className="space-y-2">
              {project.environments.map((env) => (
                <li key={env.id} className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 font-medium">
                      {env.name}
                      {env.isDefault && <Badge variant="secondary">Default</Badge>}
                    </div>
                    <div className="truncate font-mono text-xs text-muted-foreground">
                      {env.baseUrl}
                    </div>
                  </div>
                  <CopyButton
                    value={env.baseUrl}
                    label={`Copy ${env.name} base URL`}
                    variant="ghost"
                  />
                </li>
              ))}
            </ul>
          )}
          <p className="border-t pt-3 text-xs text-muted-foreground">
            Updated {formatRelative(project.updatedAt)} ·{' '}
            <Link
              to="settings"
              className="inline-flex items-center gap-1 underline-offset-4 hover:underline"
            >
              <Settings className="h-3 w-3" aria-hidden /> Settings
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

/** The project's MCP endpoint and the next steps toward an agent calling it. */
function ConnectCard({ slug }: { slug: string }) {
  const url = mcpUrl(slug);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="text-base">
          Connect an agent
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {url ? (
          <div className="flex gap-2">
            <code className="block min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-md bg-muted p-2">
              {url}
            </code>
            <CopyButton value={url} label="Copy MCP URL" />
          </div>
        ) : (
          <p className="text-muted-foreground">
            The MCP URL can’t be shown: this site has no public API address configured.
          </p>
        )}
        <p className="text-muted-foreground">
          Agents call this project’s enabled tools at this endpoint with an API key.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" asChild>
            <Link to="connect">
              <Plug aria-hidden /> Set up a client
            </Link>
          </Button>
          <Button size="sm" variant="outline" asChild>
            <Link to="tools">
              <Wrench aria-hidden /> Tools
            </Link>
          </Button>
          <Button size="sm" variant="outline" asChild>
            <Link to="import">
              <FileCode2 aria-hidden /> Import a spec
            </Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
