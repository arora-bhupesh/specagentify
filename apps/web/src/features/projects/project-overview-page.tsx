import type { ProjectDetail } from '@specagentify/shared';
import { FileCode2, Globe, Settings } from 'lucide-react';
import { Link, useOutletContext } from 'react-router-dom';
import { CopyButton } from '@/components/copy-button';
import { EmptyState } from '@/components/empty-state';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatRelative } from '@/lib/format';

export function ProjectOverviewPage() {
  const project = useOutletContext<ProjectDetail>();

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-2">
        <EmptyState
          icon={FileCode2}
          title="No tools yet"
          description="Import this API’s OpenAPI or Swagger spec to generate tools. Spec import arrives in the next release."
        />
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Environments</CardTitle>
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
