import type { AuthProfile } from '@specagentify/shared';
import { KeyRound, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { type Column, DataTable } from '@/components/data-table';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { useProjectSlug } from '@/features/projects/project-layout';
import { describeError } from '@/lib/error-actions';
import { useCredentials, useDeleteCredential, useUpdateCredential } from './api';
import { CredentialDialog } from './credential-dialog';

const typeLabels: Record<string, string> = {
  BEARER: 'Bearer token',
  API_KEY: 'API key',
  BASIC: 'Basic auth',
  HEADER: 'Custom header',
  OAUTH2: 'OAuth 2',
};

/** Project credentials: who the upstream API thinks the tools are. */
export function CredentialsPage() {
  const slug = useProjectSlug();
  const credentials = useCredentials(slug);
  const update = useUpdateCredential(slug);
  const remove = useDeleteCredential(slug);
  const [editing, setEditing] = useState<AuthProfile | null | 'new'>(null);
  const [deleting, setDeleting] = useState<AuthProfile | null>(null);

  const fail = (error: unknown) => {
    const described = describeError(error);
    toast.error(described.title, { description: described.description });
  };

  const columns: Column<AuthProfile>[] = [
    {
      id: 'name',
      header: 'Name',
      cell: (profile) => (
        <div>
          <Can permission="credentials:write">
            <Button
              variant="link"
              className="h-auto p-0 font-medium"
              onClick={() => setEditing(profile)}
            >
              {profile.name}
            </Button>
          </Can>
          <div className="text-xs text-muted-foreground">
            {typeLabels[profile.type]} ·{' '}
            {profile.hasSecret ? profile.secretHint : 'no secret'}
          </div>
        </div>
      ),
    },
    {
      id: 'scope',
      header: 'Applies to',
      cell: (profile) => (
        <div className="flex flex-wrap gap-1">
          <Badge variant="outline">
            {profile.toolName ? `Tool ${profile.toolName}` : 'All tools'}
          </Badge>
          <Badge variant="outline">
            {profile.environmentName ?? 'All environments'}
          </Badge>
        </div>
      ),
    },
    {
      id: 'active',
      header: 'Active',
      cell: (profile) => (
        <Can permission="credentials:write">
          <Switch
            aria-label={`${profile.isActive ? 'Deactivate' : 'Activate'} ${profile.name}`}
            checked={profile.isActive}
            disabled={update.isPending}
            onCheckedChange={(isActive) =>
              // Only the switch's field: the secret is never re-sent.
              void update
                .mutateAsync({
                  id: profile.id,
                  body: { version: profile.version, isActive },
                })
                .catch(fail)
            }
          />
        </Can>
      ),
    },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      cell: (profile) => (
        <Can permission="credentials:write">
          <Button size="sm" variant="ghost" onClick={() => setDeleting(profile)}>
            Delete<span className="sr-only"> {profile.name}</span>
          </Button>
        </Can>
      ),
    },
  ];

  const addButton = (
    <Can permission="credentials:write">
      <Button onClick={() => setEditing('new')}>
        <Plus aria-hidden /> Add credentials
      </Button>
    </Can>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Sent with every tool call. The most specific active credential wins: tool and
          environment, then tool, then environment, then project-wide.
        </p>
        {addButton}
      </div>
      {credentials.isError ? (
        <ErrorState
          error={credentials.error}
          onRetry={() => void credentials.refetch()}
        />
      ) : (
        <DataTable
          label="Credentials"
          columns={columns}
          rows={credentials.data}
          getRowId={(profile) => profile.id}
          loading={credentials.isPending}
          empty={
            <EmptyState
              icon={KeyRound}
              title="No credentials yet"
              description="If the API needs a key, token or login, add it here. Calls go out without credentials until you do."
              action={addButton}
            />
          }
        />
      )}
      {editing !== null && (
        <CredentialDialog
          key={editing === 'new' ? 'new' : editing.id}
          slug={slug}
          profile={editing === 'new' ? null : editing}
          open
          onOpenChange={(open) => !open && setEditing(null)}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete ${deleting?.name ?? 'credential'}?`}
        description="Tool calls that used it will fall back to a less specific credential, or none. This can’t be undone."
        confirmLabel="Delete"
        destructive
        pending={remove.isPending}
        onConfirm={async () => {
          if (!deleting) return;
          await remove
            .mutateAsync(deleting.id)
            .then(() => toast.success('Credential deleted'), fail);
          setDeleting(null);
        }}
      />
    </div>
  );
}
