import { mcpGrantAccessLabels, type McpGrant } from '@specagentify/shared';
import { PlugZap } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { type Column, DataTable } from '@/components/data-table';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { describeError } from '@/lib/error-actions';
import { formatDateTime, formatRelative } from '@/lib/format';
import { useDisconnectApp, useMcpGrants } from './api';

/**
 * Apps that connected with OAuth (S19), on the API keys page: the other way
 * an agent reaches a project. Shown only to people who may manage keys.
 */
export function ConnectedAppsSection({ seesAll }: { seesAll: boolean }) {
  const grants = useMcpGrants();
  const disconnect = useDisconnectApp();
  const [confirming, setConfirming] = useState<McpGrant | null>(null);

  const columns: Column<McpGrant>[] = [
    {
      id: 'app',
      header: 'App',
      cell: (grant) => (
        <div>
          <div className="font-medium">{grant.clientName}</div>
          {seesAll && (
            <div className="text-xs text-muted-foreground">
              {grant.user.email ?? 'Unknown person'}
            </div>
          )}
        </div>
      ),
    },
    {
      id: 'reach',
      header: 'Reaches',
      cell: (grant) => (
        <Badge variant="outline">
          {grant.project.name}
          {grant.toolset ? ` · ${grant.toolset.name}` : ''}
        </Badge>
      ),
    },
    {
      id: 'access',
      header: 'Access',
      cell: (grant) => (
        <Badge variant={grant.access === 'write' ? 'warning' : 'secondary'}>
          {mcpGrantAccessLabels[grant.access]}
        </Badge>
      ),
    },
    {
      id: 'used',
      header: 'Last used',
      cell: (grant) =>
        grant.lastUsedAt ? (
          <span title={formatDateTime(grant.lastUsedAt)}>
            {formatRelative(grant.lastUsedAt)}
          </span>
        ) : (
          <span className="text-muted-foreground">Never</span>
        ),
    },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      cell: (grant) => (
        <Can permission="apikeys:manage:own">
          <Button variant="ghost" size="sm" onClick={() => setConfirming(grant)}>
            Disconnect<span className="sr-only"> {grant.clientName}</span>
          </Button>
        </Can>
      ),
    },
  ];

  const confirm = async () => {
    if (!confirming) return;
    try {
      await disconnect.mutateAsync(confirming);
      toast.success(`${confirming.clientName} disconnected`);
    } catch (error) {
      const described = describeError(error);
      toast.error(described.title, { description: described.description });
    }
    setConfirming(null);
  };

  return (
    <section aria-labelledby="connected-apps-heading" className="space-y-3">
      <div>
        <h2 id="connected-apps-heading" className="text-lg font-semibold">
          Connected apps
        </h2>
        <p className="text-sm text-muted-foreground">
          MCP clients that signed in with OAuth instead of using a key. Each reaches one
          project (or toolset) with the access chosen when it was connected.
        </p>
      </div>
      {grants.isError ? (
        <ErrorState error={grants.error} onRetry={() => void grants.refetch()} />
      ) : (
        <DataTable
          label="Connected apps"
          columns={columns}
          rows={grants.data}
          getRowId={(grant) => grant.id}
          loading={grants.isPending}
          empty={
            <EmptyState
              icon={PlugZap}
              title="No connected apps"
              description="Clients that support OAuth can connect with just the MCP URL; you choose what they reach when you sign in."
            />
          }
        />
      )}
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={`Disconnect ${confirming?.clientName ?? ''}?`}
        description="The app is refused from its next request. To use it again, connect it again from the app."
        confirmLabel="Disconnect"
        destructive
        pending={disconnect.isPending}
        onConfirm={confirm}
      />
    </section>
  );
}
