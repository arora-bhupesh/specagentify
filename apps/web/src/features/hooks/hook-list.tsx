import {
  type Hook,
  hookPhaseLabels,
  hookPhases,
  hookStepLabels,
} from '@specagentify/shared';
import { Pencil, Plus, Trash2, Workflow } from 'lucide-react';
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
import { type HookQuery, useDeleteHook, useHooks } from './api';
import { type HookDefaults, HookDialog } from './hook-dialog';

const scopeLabels: Record<Hook['scope'], string> = {
  ACCOUNT: 'Workspace',
  PROJECT: 'Project',
  TOOL: 'Tool',
};

function whereText(hook: Hook): string {
  const target =
    hook.scope === 'ACCOUNT'
      ? 'Every project'
      : hook.scope === 'PROJECT'
        ? (hook.projectName ?? 'A project')
        : `${hook.toolName ?? 'A tool'} in ${hook.projectName ?? 'a project'}`;
  const applies = hook.appliesTo;
  if (!applies) return target;
  if (applies.tags) return `${target} · tools tagged ${applies.tags.join(', ')}`;
  return `${target} · ${applies.safety === 'write' ? 'tools that change data' : 'read-only tools'}`;
}

function stepsText(hook: Hook): string {
  if (!hook.steps)
    return 'The stored steps can’t be read: calls it covers fail until it’s fixed';
  return hook.steps
    .map(
      (step) =>
        hookStepLabels[step.type as keyof typeof hookStepLabels] ?? String(step.type),
    )
    .join(' → ');
}

/**
 * Hooks grouped by phase, each group in run order, with create/edit/delete.
 * Used on the workspace page, a project's tab and a tool's overview.
 */
export function HookList({
  query = {},
  defaults = {},
  emptyText,
  compact = false,
}: {
  query?: HookQuery;
  defaults?: HookDefaults;
  emptyText: string;
  compact?: boolean;
}) {
  const hooks = useHooks(query);
  const remove = useDeleteHook();
  // Under a page title (h1) or inside a section (h3).
  const GroupHeading = compact ? 'h4' : 'h2';
  const [editing, setEditing] = useState<Hook | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<Hook | null>(null);

  const addButton = (
    <Can permission="hooks:write">
      <Button
        size="sm"
        variant={compact ? 'outline' : 'default'}
        onClick={() => setEditing(null)}
      >
        <Plus aria-hidden="true" />
        New hook
      </Button>
    </Can>
  );

  let body;
  if (hooks.isPending) {
    body = (
      <div
        className="space-y-2"
        role="status"
        aria-busy="true"
        aria-label="Loading hooks"
      >
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  } else if (hooks.isError) {
    body = <ErrorState error={hooks.error} onRetry={() => void hooks.refetch()} />;
  } else if (hooks.data.length === 0) {
    body = compact ? (
      <p className="text-sm text-muted-foreground">{emptyText}</p>
    ) : (
      <EmptyState
        icon={Workflow}
        title="No hooks yet"
        description={emptyText}
        action={addButton}
      />
    );
  } else {
    body = hookPhases.map((phase) => {
      const group = hooks.data.filter((h) => h.phase === phase);
      if (group.length === 0) return null;
      return (
        <section key={phase} aria-label={hookPhaseLabels[phase]} className="space-y-1">
          <GroupHeading className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {hookPhaseLabels[phase]}
          </GroupHeading>
          <ul className="divide-y rounded-md border">
            {group.map((hook) => (
              <li key={hook.id} className="flex items-start gap-3 p-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{hook.name}</span>
                    <Badge variant="outline">{scopeLabels[hook.scope]}</Badge>
                    {!hook.enabled && <Badge variant="outline">Off</Badge>}
                    {!hook.steps && <Badge variant="destructive">Broken</Badge>}
                    <span className="text-xs text-muted-foreground tabular-nums">
                      Priority {hook.priority}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">{whereText(hook)}</p>
                  <p className="text-sm">{stepsText(hook)}</p>
                </div>
                <div className="flex shrink-0 gap-1">
                  <Can permission="hooks:write">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Edit ${hook.name}`}
                      onClick={() => setEditing(hook)}
                    >
                      <Pencil aria-hidden="true" />
                    </Button>
                  </Can>
                  <Can permission="hooks:write">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Delete ${hook.name}`}
                      onClick={() => setDeleting(hook)}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </Can>
                </div>
              </li>
            ))}
          </ul>
        </section>
      );
    });
  }

  const showHeaderButton = compact || (hooks.data?.length ?? 0) > 0;
  return (
    <div className="space-y-3">
      {showHeaderButton && <div className="flex justify-end">{addButton}</div>}
      {body}
      {editing !== undefined && (
        <HookDialog
          key={editing?.id ?? 'new'}
          hook={editing}
          defaults={defaults}
          onOpenChange={(open) => !open && setEditing(undefined)}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete ${deleting?.name ?? 'hook'}?`}
        description="Calls stop running it right away."
        confirmLabel="Delete hook"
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
