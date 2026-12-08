import type { Environment, ProjectDetail } from '@specagentify/shared';
import { MAX_ENVIRONMENTS_PER_PROJECT } from '@specagentify/shared';
import { Globe, MoreHorizontal, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { EmptyState } from '@/components/empty-state';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { usePermission } from '@/features/workspaces/workspace-context';
import { describeError } from '@/lib/error-actions';
import { useDeleteEnvironment, useUpdateEnvironment } from './api';
import { EnvironmentDialog } from './environment-dialog';

export function EnvironmentsSection({ project }: { project: ProjectDetail }) {
  const canWrite = usePermission('projects:write');
  const [editing, setEditing] = useState<Environment | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Environment | null>(null);
  const update = useUpdateEnvironment(project.slug);
  const remove = useDeleteEnvironment(project.slug);
  const atLimit = project.environments.length >= MAX_ENVIRONMENTS_PER_PROJECT;

  const fail = (error: unknown) => {
    const described = describeError(error);
    toast.error(described.title, { description: described.description });
  };

  const makeDefault = async (env: Environment) => {
    try {
      await update.mutateAsync({
        id: env.id,
        input: { version: env.version, isDefault: true },
      });
      toast.success(`${env.name} is now the default`);
    } catch (error) {
      fail(error);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      await remove.mutateAsync(deleting.id);
      toast.success(`Deleted ${deleting.name}`);
      setDeleting(null);
    } catch (error) {
      fail(error);
    }
  };

  const addButton = (
    <Can permission="projects:write">
      <Button
        variant="outline"
        size="sm"
        disabled={atLimit}
        onClick={() => setEditing('new')}
      >
        <Plus aria-hidden /> Add environment
      </Button>
    </Can>
  );

  return (
    <Card id="environments">
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <div className="space-y-1">
          <CardTitle className="text-base">Environments</CardTitle>
          <p className="text-sm text-muted-foreground">
            Base URLs your tools call. Requests to any other host are blocked.
          </p>
        </div>
        {project.environments.length > 0 && addButton}
      </CardHeader>
      <CardContent>
        {project.environments.length === 0 ? (
          <EmptyState
            icon={Globe}
            title="No base URL yet"
            description="Add the URL of the API (for example its production server). Agents’ calls will be sent there."
            action={addButton}
          />
        ) : (
          <ul className="divide-y rounded-md border">
            {project.environments.map((env) => (
              <li key={env.id} className="flex items-start justify-between gap-4 p-4">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 font-medium">
                    {env.name}
                    {env.isDefault && <Badge variant="secondary">Default</Badge>}
                  </div>
                  <div className="break-all font-mono text-sm">{env.baseUrl}</div>
                  {env.extraAllowedHosts.length > 0 && (
                    <div className="text-xs text-muted-foreground">
                      Also allowed:{' '}
                      <span className="font-mono">
                        {env.extraAllowedHosts.join(', ')}
                      </span>
                    </div>
                  )}
                </div>
                {canWrite && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Actions for ${env.name}`}
                      >
                        <MoreHorizontal aria-hidden />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setEditing(env)}>
                        Edit
                      </DropdownMenuItem>
                      {!env.isDefault && (
                        <DropdownMenuItem onSelect={() => void makeDefault(env)}>
                          Make default
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        className="text-destructive focus:text-destructive"
                        onSelect={() => setDeleting(env)}
                      >
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <EnvironmentDialog
        projectSlug={project.slug}
        environment={editing === 'new' || editing === null ? undefined : editing}
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete ${deleting?.name ?? 'environment'}?`}
        description={
          deleting?.isDefault && project.environments.length > 1
            ? 'This is the default environment. Make another environment the default first.'
            : 'Tools will no longer be able to call this base URL. This can’t be undone.'
        }
        confirmLabel="Delete environment"
        destructive
        pending={remove.isPending}
        onConfirm={confirmDelete}
      />
    </Card>
  );
}
