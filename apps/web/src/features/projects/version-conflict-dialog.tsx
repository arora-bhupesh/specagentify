import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export type FieldDiff = { label: string; mine: string; theirs: string };

type VersionConflictDialogProps = {
  open: boolean;
  diffs: FieldDiff[];
  onUseTheirs: () => void;
  onKeepMine: () => void;
  onCancel: () => void;
  pending?: boolean;
};

/**
 * Merge prompt for a 409 VERSION_CONFLICT (03 UX principle 5): show what
 * changed on both sides and let the user choose, never silently overwrite.
 */
export function VersionConflictDialog({
  open,
  diffs,
  onUseTheirs,
  onKeepMine,
  onCancel,
  pending = false,
}: VersionConflictDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !pending && onCancel()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Someone else changed this project</DialogTitle>
          <DialogDescription>
            It was saved by someone else while you were editing. Choose which version to
            keep.
          </DialogDescription>
        </DialogHeader>
        {diffs.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Their change doesn’t touch the fields you edited. Saving keeps both changes.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-sm">
              <caption className="sr-only">Conflicting fields</caption>
              <thead className="bg-muted/50 text-left text-xs uppercase text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2">
                    Field
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Your version
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Their version
                  </th>
                </tr>
              </thead>
              <tbody>
                {diffs.map((diff) => (
                  <tr key={diff.label} className="border-t align-top">
                    <th scope="row" className="px-3 py-2 text-left font-medium">
                      {diff.label}
                    </th>
                    <td className="break-all px-3 py-2">{diff.mine || '—'}</td>
                    <td className="break-all px-3 py-2">{diff.theirs || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onUseTheirs}>
            Use their version
          </Button>
          <Button disabled={pending} onClick={onKeepMine}>
            {pending
              ? 'Saving…'
              : diffs.length === 0
                ? 'Save my changes'
                : 'Keep my version'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
