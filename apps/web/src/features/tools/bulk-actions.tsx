import { useState } from 'react';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { useEnrichmentStatus } from '@/features/enrichment/api';
import { RunDialog } from '@/features/enrichment/run-dialog';
import { showUndoToast } from '@/components/undo-toast';
import { describeError } from '@/lib/error-actions';
import { useBulkTools } from './api';

/** Bar shown while tools are selected: enable, disable (with Undo), delete. */
export function BulkActions({
  slug,
  selected,
  setSelected,
}: {
  slug: string;
  selected: Set<string>;
  setSelected: (next: Set<string>) => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const ai = useEnrichmentStatus(slug);
  const bulk = useBulkTools(slug);
  const runBulk = async (action: 'enable' | 'disable' | 'delete') => {
    const toolIds = [...selected];
    try {
      const result = await bulk.mutateAsync({ toolIds, action });
      setSelected(new Set());
      const skipped =
        result.skipped.length > 0
          ? ` (${result.skipped.length} skipped: ${result.skipped[0]!.reason.toLowerCase()})`
          : '';
      if (action === 'disable' && result.changed > 0) {
        showUndoToast({
          message: `${result.changed} tool${result.changed === 1 ? '' : 's'} disabled${skipped}`,
          onUndo: () => bulk.mutateAsync({ toolIds, action: 'enable' }),
          undoneMessage: 'Re-enabled',
        });
      } else {
        toast.success(
          `${result.changed} tool${result.changed === 1 ? '' : 's'} ${action}d${skipped}`,
        );
      }
    } catch (error) {
      const described = describeError(error);
      toast.error(described.title, { description: described.description });
    }
  };

  if (selected.size === 0) return null;
  return (
    <>
      <div
        role="region"
        aria-label="Bulk actions"
        className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 p-2 text-sm"
      >
        <span className="px-2">{selected.size} selected</span>
        <Can permission="tools:write">
          <Button
            size="sm"
            variant="outline"
            disabled={bulk.isPending}
            onClick={() => void runBulk('enable')}
          >
            Enable
          </Button>
        </Can>
        <Can permission="tools:write">
          <Button
            size="sm"
            variant="outline"
            disabled={bulk.isPending}
            onClick={() => void runBulk('disable')}
          >
            Disable
          </Button>
        </Can>
        <Can permission="tools:write">
          <Button
            size="sm"
            variant="outline"
            disabled={bulk.isPending}
            onClick={() => setConfirmDelete(true)}
          >
            Delete
          </Button>
        </Can>
        {ai.usable && (
          <Can permission="tools:write">
            <Button size="sm" variant="outline" onClick={() => setSuggesting(true)}>
              Suggest improvements
            </Button>
          </Can>
        )}
        <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
          Clear
        </Button>
      </div>
      <RunDialog
        slug={slug}
        toolIds={[...selected]}
        open={suggesting}
        onOpenChange={setSuggesting}
        onStarted={() => setSelected(new Set())}
      />
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete ${selected.size} tool${selected.size === 1 ? '' : 's'}?`}
        description="Only manual tools and tools no longer in the spec are deleted; others are skipped. This can’t be undone."
        confirmLabel="Delete"
        destructive
        pending={bulk.isPending}
        onConfirm={async () => {
          await runBulk('delete');
          setConfirmDelete(false);
        }}
      />
    </>
  );
}
