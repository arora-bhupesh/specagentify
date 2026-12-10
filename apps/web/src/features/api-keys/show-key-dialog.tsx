import { TriangleAlert } from 'lucide-react';
import { useId, useState } from 'react';
import { CopyButton } from '@/components/copy-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { publicApiUrl } from '@/config/env';

/**
 * The only time anyone sees the full key. It lives in this component's props
 * and is dropped when the dialog closes.
 */
export function ShowKeyDialog({
  name,
  secret,
  onDone,
}: {
  name: string;
  secret: string;
  onDone: () => void;
}) {
  const ids = { key: useId(), saved: useId() };
  const [saved, setSaved] = useState(false);
  const base = publicApiUrl();
  const curl = base
    ? `curl -H "Authorization: Bearer ${secret}" ${base}/api/agent/whoami`
    : null;
  return (
    <Dialog open onOpenChange={(open) => !open && saved && onDone()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Copy the key for {name}</DialogTitle>
          <DialogDescription>
            Store it somewhere safe, such as your agent’s secret manager.
          </DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-4">
          <p className="flex items-start gap-2 rounded-md bg-amber-100 p-3 text-sm text-amber-900 dark:bg-amber-900/40 dark:text-amber-100">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            You won’t see this key again. If you lose it, rotate it to get a new one.
          </p>
          <div className="space-y-1">
            <Label htmlFor={ids.key}>API key</Label>
            <div className="flex gap-2">
              <Input
                id={ids.key}
                readOnly
                className="min-w-0 flex-1 font-mono text-xs"
                value={secret}
                onFocus={(e) => e.target.select()}
              />
              <CopyButton value={secret} label="Copy API key" />
            </div>
          </div>
          {curl && (
            <div className="space-y-1">
              <p className="text-sm font-medium">Check that it works</p>
              <div className="flex gap-2">
                <code className="block min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-md bg-muted p-2 text-xs">
                  {curl}
                </code>
                <CopyButton value={curl} label="Copy test command" />
              </div>
            </div>
          )}
          <label htmlFor={ids.saved} className="flex items-center gap-2 text-sm">
            <input
              id={ids.saved}
              type="checkbox"
              className="size-4"
              checked={saved}
              onChange={(e) => setSaved(e.target.checked)}
            />
            I’ve saved the key
          </label>
        </div>
        <DialogFooter>
          <Button disabled={!saved} onClick={onDone}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
