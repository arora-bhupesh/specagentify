import { guardrailTypeLabels, type Policy } from '@specagentify/shared';
import { Pencil, Plus, Shield, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { describeError } from '@/lib/error-actions';
import { type PolicyQuery, useDeletePolicy, usePolicies } from './api';
import { type PolicyDefaults, PolicyDialog } from './policy-dialog';

const scopeLabels: Record<Policy['scope'], string> = {
  ACCOUNT: 'Workspace',
  PROJECT: 'Project',
  TOOL: 'Tool',
};

function whereText(policy: Policy): string {
  if (policy.scope === 'ACCOUNT') return 'Every project';
  if (policy.scope === 'PROJECT') return policy.projectName ?? 'A project';
  return `${policy.toolName ?? 'A tool'} in ${policy.projectName ?? 'a project'}`;
}

function ruleText(policy: Policy): string {
  if (policy.kind === 'GUIDANCE') {
    const applies = policy.appliesTo;
    if (policy.scope === 'TOOL') return 'In the tool’s description';
    if (!applies) return 'In the instructions agents get when they connect';
    if (applies.tags) return `On tools tagged ${applies.tags.join(', ')}`;
    return applies.safety === 'write'
      ? 'On tools that change data'
      : 'On read-only tools';
  }
  const g = policy.guardrail;
  if (!g) return 'The stored rule can’t be read, so it blocks every call it covers';
  const parts: string[] = [guardrailTypeLabels[g.type]];
  if (g.type === 'max_calls_per_minute')
    parts[0] = `At most ${g.limit} calls a minute per tool`;
  if (g.type === 'deny_tools' && (g.tags || g.nameGlob)) {
    parts.push(
      [g.tags && `tagged ${g.tags.join(', ')}`, g.nameGlob && `named ${g.nameGlob}`]
        .filter(Boolean)
        .join(' and '),
    );
  }
  if (g.apiKeyIds)
    parts.push(`${g.apiKeyIds.length} key${g.apiKeyIds.length === 1 ? '' : 's'}`);
  if (g.toolsetIds) {
    parts.push(`${g.toolsetIds.length} toolset${g.toolsetIds.length === 1 ? '' : 's'}`);
  }
  return parts.join(' · ');
}

/**
 * Policies in the order agents see them, with create/edit/delete. Used on
 * the workspace page, a project's tab and a tool's overview.
 */
export function PolicyList({
  query = {},
  defaults = {},
  emptyText,
  compact = false,
}: {
  query?: PolicyQuery;
  defaults?: PolicyDefaults;
  emptyText: string;
  compact?: boolean;
}) {
  const policies = usePolicies(query);
  const remove = useDeletePolicy();
  const [editing, setEditing] = useState<Policy | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<Policy | null>(null);

  const addButton = (
    <Can permission="policies:write">
      <Button
        size="sm"
        variant={compact ? 'outline' : 'default'}
        onClick={() => setEditing(null)}
      >
        <Plus aria-hidden="true" />
        New policy
      </Button>
    </Can>
  );

  let body;
  if (policies.isPending) {
    body = (
      <div
        className="space-y-2"
        role="status"
        aria-busy="true"
        aria-label="Loading policies"
      >
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  } else if (policies.isError) {
    body = (
      <ErrorState error={policies.error} onRetry={() => void policies.refetch()} />
    );
  } else if (policies.data.length === 0) {
    body = compact ? (
      <p className="text-sm text-muted-foreground">{emptyText}</p>
    ) : (
      <EmptyState
        icon={Shield}
        title="No policies yet"
        description={emptyText}
        action={addButton}
      />
    );
  } else {
    body = (
      <ul className="divide-y rounded-md border" aria-label="Policies">
        {policies.data.map((policy) => (
          <li key={policy.id} className="flex items-start gap-3 p-3">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{policy.name}</span>
                <Badge
                  variant={policy.kind === 'GUARDRAIL' ? 'destructive' : 'secondary'}
                >
                  {policy.kind === 'GUARDRAIL' ? 'Enforced' : 'Guidance'}
                </Badge>
                <Badge variant="outline">{scopeLabels[policy.scope]}</Badge>
                {!policy.enabled && <Badge variant="outline">Off</Badge>}
                <span className="text-xs text-muted-foreground tabular-nums">
                  Priority {policy.priority}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                {whereText(policy)} · {ruleText(policy)}
              </p>
              {policy.content && (
                <p className="line-clamp-2 text-sm whitespace-pre-wrap">
                  {policy.content}
                </p>
              )}
            </div>
            <div className="flex shrink-0 gap-1">
              <Can permission="policies:write">
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Edit ${policy.name}`}
                  onClick={() => setEditing(policy)}
                >
                  <Pencil aria-hidden="true" />
                </Button>
              </Can>
              <Can permission="policies:write">
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Delete ${policy.name}`}
                  onClick={() => setDeleting(policy)}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </Can>
            </div>
          </li>
        ))}
      </ul>
    );
  }

  const showHeaderButton = compact || (policies.data?.length ?? 0) > 0;
  return (
    <div className="space-y-3">
      {showHeaderButton && <div className="flex justify-end">{addButton}</div>}
      {body}
      {editing !== undefined && (
        <PolicyDialog
          key={editing?.id ?? 'new'}
          policy={editing}
          defaults={defaults}
          onOpenChange={(open) => !open && setEditing(undefined)}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete ${deleting?.name ?? 'policy'}?`}
        description="Agents stop seeing it, or being held to it, on their next request."
        confirmLabel="Delete policy"
        destructive
        pending={remove.isPending}
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await remove.mutateAsync(deleting.id);
            toast.success(`Deleted ${deleting.name}`);
            setDeleting(null);
          } catch (error) {
            const described = describeError(error);
            toast.error(described.title, { description: described.description });
          }
        }}
      />
    </div>
  );
}
