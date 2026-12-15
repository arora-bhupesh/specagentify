import {
  apiKeyCapabilityLabels,
  type ApiKeyView,
  type CreatedApiKey,
} from '@specagentify/shared';
import { KeyRound, MoreHorizontal, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { type Column, DataTable } from '@/components/data-table';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { PageHeader } from '@/components/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ConnectedAppsSection } from '@/features/connected-apps/connected-apps-section';
import { usePermission } from '@/features/workspaces/workspace-context';
import { describeError } from '@/lib/error-actions';
import { formatDateTime, formatRelative } from '@/lib/format';
import { useApiKeys, useDeleteApiKey, useRevokeApiKey, useRotateApiKey } from './api';
import { ApiKeyDialog } from './api-key-dialog';
import { ShowKeyDialog } from './show-key-dialog';

const statusBadge: Record<
  ApiKeyView['status'],
  { label: string; variant: 'success' | 'warning' | 'secondary' | 'destructive' }
> = {
  active: { label: 'Active', variant: 'success' },
  rotated: { label: 'Rotated, retiring', variant: 'warning' },
  expired: { label: 'Expired', variant: 'secondary' },
  revoked: { label: 'Revoked', variant: 'destructive' },
};

type Pending = { kind: 'rotate' | 'revoke' | 'delete'; key: ApiKeyView };

const confirmCopy: Record<
  Pending['kind'],
  { title: (name: string) => string; description: string; label: string }
> = {
  rotate: {
    title: (name) => `Rotate ${name}?`,
    description:
      'You get a new key with the same access. The current key keeps working for 24 hours so you can swap it in your agent.',
    label: 'Rotate',
  },
  revoke: {
    title: (name) => `Revoke ${name}?`,
    description:
      'Agents using it are refused from the next request. This can’t be undone.',
    label: 'Revoke',
  },
  delete: {
    title: (name) => `Delete ${name}?`,
    description:
      'The key stops working and disappears from this list. Its audit history stays.',
    label: 'Delete',
  },
};

/** Agent API keys: create, scope, rotate and revoke. */
export function ApiKeysPage() {
  const allowed = usePermission('apikeys:manage:own');
  const seesAll = usePermission('apikeys:manage');
  const keys = useApiKeys(allowed);
  const rotate = useRotateApiKey();
  const revoke = useRevokeApiKey();
  const remove = useDeleteApiKey();
  const [editing, setEditing] = useState<ApiKeyView | 'new' | null>(null);
  const [confirming, setConfirming] = useState<Pending | null>(null);
  const [shown, setShown] = useState<CreatedApiKey | null>(null);

  const fail = (error: unknown) => {
    const described = describeError(error);
    toast.error(described.title, { description: described.description });
  };

  const runConfirmed = async () => {
    if (!confirming) return;
    const { kind, key } = confirming;
    try {
      if (kind === 'rotate') setShown(await rotate.mutateAsync(key.id));
      if (kind === 'revoke') {
        await revoke.mutateAsync(key.id);
        toast.success(`${key.name} revoked`);
      }
      if (kind === 'delete') {
        await remove.mutateAsync(key.id);
        toast.success(`${key.name} deleted`);
      }
    } catch (error) {
      fail(error);
    }
    setConfirming(null);
  };

  const columns: Column<ApiKeyView>[] = [
    {
      id: 'name',
      header: 'Name',
      cell: (key) => (
        <div>
          <Button
            variant="link"
            className="h-auto p-0 font-medium"
            disabled={key.status !== 'active'}
            onClick={() => setEditing(key)}
          >
            {key.name}
          </Button>
          <div className="font-mono text-xs text-muted-foreground">
            {key.displayKey}
          </div>
        </div>
      ),
    },
    {
      id: 'projects',
      header: 'Projects',
      cell: (key) => (
        <div className="flex flex-wrap gap-1">
          {key.projects.map((p) => (
            <Badge key={p.projectId} variant="outline">
              {p.projectName}
              {p.environmentName ? ` · ${p.environmentName}` : ''}
              {p.toolsets
                ? ` · ${p.toolsets.map((t) => t.name).join(', ') || 'no toolsets'}`
                : ''}
            </Badge>
          ))}
        </div>
      ),
    },
    {
      id: 'capabilities',
      header: 'Can',
      cell: (key) => (
        <ul className="text-xs text-muted-foreground">
          {key.capabilities.map((c) => (
            <li key={c}>{apiKeyCapabilityLabels[c]}</li>
          ))}
        </ul>
      ),
    },
    {
      id: 'lastUsed',
      header: 'Last used',
      cell: (key) =>
        key.lastUsedAt ? (
          <time dateTime={key.lastUsedAt} title={formatDateTime(key.lastUsedAt)}>
            {formatRelative(key.lastUsedAt)}
          </time>
        ) : (
          <span className="text-muted-foreground">Never</span>
        ),
    },
    {
      id: 'expires',
      header: 'Expires',
      cell: (key) =>
        key.expiresAt ? (
          <time dateTime={key.expiresAt} title={formatDateTime(key.expiresAt)}>
            {formatRelative(key.expiresAt)}
          </time>
        ) : (
          <span className="text-amber-700 dark:text-amber-300">Never</span>
        ),
    },
    {
      id: 'status',
      header: 'Status',
      cell: (key) => (
        <Badge variant={statusBadge[key.status].variant}>
          {statusBadge[key.status].label}
        </Badge>
      ),
    },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      cell: (key) => (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={`Actions for ${key.name}`}>
              <MoreHorizontal aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {key.status === 'active' && (
              <>
                <DropdownMenuItem onSelect={() => setEditing(key)}>
                  Edit
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => setConfirming({ kind: 'rotate', key })}
                >
                  Rotate
                </DropdownMenuItem>
              </>
            )}
            {key.status !== 'revoked' && (
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onSelect={() => setConfirming({ kind: 'revoke', key })}
              >
                Revoke
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              onSelect={() => setConfirming({ kind: 'delete', key })}
            >
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ),
    },
  ];

  const createButton = (
    <Can permission="apikeys:manage:own">
      <Button onClick={() => setEditing('new')}>
        <Plus aria-hidden /> Create key
      </Button>
    </Can>
  );

  const copy = confirming ? confirmCopy[confirming.kind] : null;
  return (
    <div className="space-y-6">
      <PageHeader
        title="API keys"
        description={
          seesAll
            ? 'Keys your agents use to connect. You see every key in this workspace.'
            : 'Keys your agents use to connect. You see the keys you created.'
        }
        actions={createButton}
      />
      {!allowed ? (
        <EmptyState
          icon={KeyRound}
          title="Editors and above manage API keys"
          description="Ask a workspace owner or admin if an agent needs access."
        />
      ) : keys.isError ? (
        <ErrorState error={keys.error} onRetry={() => void keys.refetch()} />
      ) : (
        <DataTable
          label="API keys"
          columns={columns}
          rows={keys.data}
          getRowId={(key) => key.id}
          loading={keys.isPending}
          empty={
            <EmptyState
              icon={KeyRound}
              title="No API keys yet"
              description="Create a key for each agent, limited to the projects it needs. Keys expire, and you can revoke them at any time."
              action={createButton}
            />
          }
        />
      )}
      {allowed && <ConnectedAppsSection seesAll={seesAll} />}
      {editing !== null && (
        <ApiKeyDialog
          key={editing === 'new' ? 'new' : editing.id}
          apiKey={editing === 'new' ? null : editing}
          open
          onOpenChange={(open) => !open && setEditing(null)}
          onCreated={(created) => {
            setEditing(null);
            setShown(created);
          }}
        />
      )}
      {shown && (
        <ShowKeyDialog
          name={shown.apiKey.name}
          secret={shown.key}
          onDone={() => setShown(null)}
        />
      )}
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={copy?.title(confirming?.key.name ?? '') ?? ''}
        description={copy?.description ?? ''}
        confirmLabel={copy?.label ?? ''}
        destructive={confirming?.kind !== 'rotate'}
        pending={rotate.isPending || revoke.isPending || remove.isPending}
        onConfirm={runConfirmed}
      />
    </div>
  );
}
