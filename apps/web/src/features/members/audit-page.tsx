import { auditActions, permissionDeniedReason } from '@specagentify/shared';
import { Download, ScrollText } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { usePermission, useWorkspace } from '@/features/workspaces/workspace-context';
import { describeError } from '@/lib/error-actions';
import { formatDateTime, formatRelative } from '@/lib/format';
import {
  type AuditEventView,
  type AuditFilters,
  downloadAuditCsv,
  useAuditLog,
  useMembers,
} from './api';
import { selectClass } from './invite-dialog';

/** `2026-12-11` (date input) → start or end of that UTC day. */
function dayBound(value: string, end: boolean): string | undefined {
  if (!value) return undefined;
  return new Date(`${value}T${end ? '23:59:59.999' : '00:00:00.000'}Z`).toISOString();
}

function actorText(event: AuditEventView): string {
  if (event.actor.label) return event.actor.label;
  if (event.actor.type === 'apiKey') return 'Deleted API key';
  if (event.actor.type === 'user') return 'Former user';
  return event.actor.type;
}

export function AuditLogPage() {
  const canRead = usePermission('audit:read');
  if (!canRead) {
    return (
      <div className="space-y-6">
        <PageHeader title="Audit log" />
        <EmptyState
          icon={ScrollText}
          title="You can’t view the audit log"
          description={permissionDeniedReason('audit:read')}
        />
      </div>
    );
  }
  return <AuditLog />;
}

function AuditLog() {
  const { workspace } = useWorkspace();
  const members = useMembers();
  const [action, setAction] = useState('');
  const [actorId, setActorId] = useState('');
  const [targetType, setTargetType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [selected, setSelected] = useState<AuditEventView | null>(null);
  const [exporting, setExporting] = useState(false);
  const ids = {
    action: useId(),
    actor: useId(),
    target: useId(),
    from: useId(),
    to: useId(),
  };

  const filters: AuditFilters = {
    action: (action || undefined) as AuditFilters['action'],
    actorId: actorId || undefined,
    targetType: targetType.trim() || undefined,
    from: dayBound(from, false),
    to: dayBound(to, true),
  };
  const log = useAuditLog(filters);
  const events = log.data?.pages.flatMap((page) => page.items) ?? [];

  const exportCsv = async () => {
    setExporting(true);
    try {
      await downloadAuditCsv(workspace.id, filters);
    } catch (error) {
      const described = describeError(error);
      toast.error(described.title, { description: described.description });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Audit log"
        description="Who changed what in this workspace. Entries can’t be edited or deleted."
        actions={
          <Can permission="audit:read">
            <Button
              variant="outline"
              onClick={() => void exportCsv()}
              disabled={exporting}
            >
              <Download aria-hidden /> {exporting ? 'Exporting…' : 'Export CSV'}
            </Button>
          </Can>
        }
      />
      <div className="grid max-w-5xl gap-3 sm:grid-cols-5">
        <div className="space-y-1">
          <Label htmlFor={ids.action}>Action</Label>
          <select
            id={ids.action}
            className={selectClass}
            value={action}
            onChange={(e) => setAction(e.target.value)}
          >
            <option value="">All actions</option>
            {auditActions.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor={ids.actor}>Actor</Label>
          <select
            id={ids.actor}
            className={selectClass}
            value={actorId}
            onChange={(e) => setActorId(e.target.value)}
          >
            <option value="">Anyone</option>
            {members.data?.items.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.email}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor={ids.target}>Target type</Label>
          <Input
            id={ids.target}
            placeholder="e.g. api_key"
            value={targetType}
            onChange={(e) => setTargetType(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={ids.from}>From</Label>
          <Input
            id={ids.from}
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={ids.to}>To</Label>
          <Input
            id={ids.to}
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </div>
      </div>

      {log.isPending ? (
        <div
          role="status"
          aria-label="Loading audit log"
          className="max-w-5xl space-y-2"
        >
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : log.isError ? (
        <ErrorState error={log.error} onRetry={() => void log.refetch()} />
      ) : events.length === 0 ? (
        <EmptyState
          icon={ScrollText}
          title="No entries"
          description="Nothing matches these filters yet."
        />
      ) : (
        <div className="max-w-5xl space-y-3">
          <table className="w-full text-sm">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="py-2 font-medium">When</th>
                <th className="py-2 font-medium">Action</th>
                <th className="py-2 font-medium">Actor</th>
                <th className="hidden py-2 font-medium md:table-cell">Target</th>
              </tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <tr key={event.id} className="border-t">
                  <td className="py-2 pr-2 text-muted-foreground">
                    <time
                      dateTime={event.createdAt}
                      title={formatDateTime(event.createdAt)}
                    >
                      {formatRelative(event.createdAt)}
                    </time>
                  </td>
                  <td className="py-2 pr-2">
                    <button
                      type="button"
                      className="font-mono text-xs underline-offset-2 hover:underline"
                      onClick={() => setSelected(event)}
                    >
                      {event.action}
                    </button>
                  </td>
                  <td className="py-2 pr-2">{actorText(event)}</td>
                  <td className="hidden py-2 font-mono text-xs text-muted-foreground md:table-cell">
                    {event.targetType
                      ? `${event.targetType}:${event.targetId ?? ''}`
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {log.hasNextPage && (
            <Button
              variant="outline"
              onClick={() => void log.fetchNextPage()}
              disabled={log.isFetchingNextPage}
            >
              {log.isFetchingNextPage ? 'Loading…' : 'Load more'}
            </Button>
          )}
        </div>
      )}

      <Dialog
        open={selected !== null}
        onOpenChange={(open) => !open && setSelected(null)}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="font-mono">{selected?.action}</DialogTitle>
            <DialogDescription>
              {selected &&
                `${formatDateTime(selected.createdAt)} by ${actorText(selected)}`}
            </DialogDescription>
          </DialogHeader>
          {selected && (
            <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 text-sm">
              <dt className="text-muted-foreground">Actor</dt>
              <dd className="break-all font-mono text-xs">
                {selected.actor.type}:{selected.actor.id ?? '—'}
              </dd>
              <dt className="text-muted-foreground">Target</dt>
              <dd className="break-all font-mono text-xs">
                {selected.targetType
                  ? `${selected.targetType}:${selected.targetId ?? ''}`
                  : '—'}
              </dd>
              <dt className="text-muted-foreground">IP</dt>
              <dd className="font-mono text-xs">{selected.ip ?? '—'}</dd>
              <dt className="text-muted-foreground">User agent</dt>
              <dd className="break-all text-xs">{selected.userAgent ?? '—'}</dd>
              <dt className="text-muted-foreground">Request</dt>
              <dd className="break-all font-mono text-xs">
                {selected.requestId ?? '—'}
              </dd>
              <dt className="text-muted-foreground">Details</dt>
              <dd>
                <pre className="max-h-64 overflow-auto rounded bg-muted p-2 text-xs">
                  {selected.metadata === null
                    ? '—'
                    : JSON.stringify(selected.metadata, null, 2)}
                </pre>
              </dd>
            </dl>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
