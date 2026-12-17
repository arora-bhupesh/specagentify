import { MAX_ENRICHMENT_TOOLS } from '@specagentify/shared';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { describeError } from '@/lib/error-actions';
import { formatMicroUsd } from '@/lib/format';
import { useEnrichmentStatus, useRunEnrichment } from './api';
import { providerLabel } from './labels';

const tools = (count: number) => `${count} tool${count === 1 ? '' : 's'}`;

/** Says what a run covers, sends and costs before starting it. */
export function RunDialog({
  slug,
  toolIds,
  open,
  onOpenChange,
  onStarted,
}: {
  slug: string;
  /** Omit to cover every tool that needs it. */
  toolIds?: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStarted?: () => void;
}) {
  const status = useEnrichmentStatus(slug).data;
  const run = useRunEnrichment(slug);
  const [quality, setQuality] = useState(false);
  const qualityId = useId();
  if (!status?.fast || !status.quality) return null;

  const estimate = quality ? status.quality : status.fast;
  const eligible = toolIds?.length ?? estimate.tools;
  const count = Math.min(eligible, MAX_ENRICHMENT_TOOLS);
  const cost = estimate.costPerToolMicroUsd;

  const start = async () => {
    try {
      const started = await run.mutateAsync({ toolIds, quality });
      toast.success(`Working on ${tools(started.tools)}`, {
        description: 'They appear on the Suggestions tab when it’s done.',
      });
      onOpenChange(false);
      onStarted?.();
    } catch (error) {
      const described = describeError(error);
      toast.error(described.title, { description: described.description });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Suggest improvements</DialogTitle>
          <DialogDescription>
            {count === 0
              ? 'Every tool was already covered, so there is nothing to do. To try one again, select it in the tools list.'
              : `Sends the definitions of ${tools(count)} to ${providerLabel(status.provider ?? '')}. Text you wrote is never changed.`}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 text-sm">
          {status.fast.model !== status.quality.model && (
            <div className="flex items-start justify-between gap-4">
              <div>
                <Label htmlFor={qualityId}>Use the better model</Label>
                <p className="text-xs text-muted-foreground">
                  {status.quality.model} instead of {status.fast.model}. Slower and
                  costs more.
                </p>
              </div>
              <Switch id={qualityId} checked={quality} onCheckedChange={setQuality} />
            </div>
          )}
          {count > 0 && (
            <p>
              Estimated cost:{' '}
              <strong>
                {cost === null
                  ? 'unknown for this model'
                  : formatMicroUsd(cost * count)}
              </strong>
            </p>
          )}
          {eligible > count && (
            <p className="text-muted-foreground">
              One run covers {MAX_ENRICHMENT_TOOLS} of your {eligible} tools. Run it
              again for the rest.
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={count === 0 || run.isPending} onClick={() => void start()}>
            {run.isPending ? 'Starting…' : 'Start'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
