import { toast } from 'sonner';

export const UNDO_WINDOW_MS = 10_000;

type UndoToastOptions = {
  message: string;
  /** Runs when the user clicks Undo. Errors are shown as a toast. */
  onUndo: () => Promise<unknown>;
  /** Shown after a successful undo. */
  undoneMessage?: string;
};

/**
 * Reversible actions confirm with an undo toast instead of a dialog
 * (03 UX principle 3). Visible for 10 s.
 */
export function showUndoToast({
  message,
  onUndo,
  undoneMessage = 'Restored',
}: UndoToastOptions) {
  return toast.success(message, {
    duration: UNDO_WINDOW_MS,
    action: {
      label: 'Undo',
      onClick: () => {
        toast.promise(onUndo(), {
          loading: 'Undoing…',
          success: undoneMessage,
          error: (error: unknown) =>
            error instanceof Error
              ? `Couldn’t undo: ${error.message}`
              : 'Couldn’t undo',
        });
      },
    },
  });
}
