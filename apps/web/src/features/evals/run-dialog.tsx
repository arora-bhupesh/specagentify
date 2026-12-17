import type { EvalOverview } from '@specagentify/shared';
import { useId, useState } from 'react';
import { useNavigate } from 'react-router-dom';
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
import { providerLabel } from '@/features/enrichment/labels';
import { selectClass } from '@/features/tools/filter-select';
import { useToolsets } from '@/features/toolsets/api';
import { describeError } from '@/lib/error-actions';
import { formatMicroUsd } from '@/lib/format';
import { useEvalEstimate, useStartRun } from './api';
import { countOf } from './labels';

/** What a run uses, sends and costs, before it starts. */
export function RunDialog({
  slug,
  suiteId,
  overview,
  onClose,
}: {
  slug: string;
  suiteId: string;
  overview: EvalOverview;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const ids = { toolset: useId(), quality: useId(), live: useId() };
  const [toolsetId, setToolsetId] = useState('');
  const [quality, setQuality] = useState(false);
  const [live, setLive] = useState(false);
  const toolsets = useToolsets(slug);
  const estimate = useEvalEstimate(slug, suiteId, {
    toolsetId: toolsetId || undefined,
    quality,
  });
  const start = useStartRun(slug, suiteId);
  const { models } = overview;
  const goesLive = live && overview.liveAllowed;

  const submit = async () => {
    try {
      const { runId } = await start.mutateAsync({
        quality,
        live: goesLive,
        ...(toolsetId ? { toolsetId } : {}),
      });
      onClose();
      void navigate(`/projects/${slug}/evals/runs/${runId}`);
    } catch (error) {
      const described = describeError(error);
      toast.error(described.title, { description: described.description });
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Run this suite</DialogTitle>
          <DialogDescription>
            Sends your requests and tool definitions to{' '}
            {providerLabel(overview.provider ?? '')}.{' '}
            {goesLive
              ? 'Read-only tools are really called; for the rest the agent gets made-up answers.'
              : 'Tools aren’t really called: the agent gets made-up answers.'}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 text-sm">
          <div className="flex flex-col gap-1">
            <Label htmlFor={ids.toolset}>Tools the agent gets</Label>
            <select
              id={ids.toolset}
              className={selectClass}
              value={toolsetId}
              onChange={(e) => setToolsetId(e.target.value)}
            >
              <option value="">All tools of this project</option>
              {toolsets.data?.map((toolset) => (
                <option key={toolset.id} value={toolset.id}>
                  {toolset.name}
                </option>
              ))}
            </select>
          </div>
          {models && models.fast !== models.quality && (
            <div className="flex items-start justify-between gap-4">
              <div>
                <Label htmlFor={ids.quality}>Use the better model</Label>
                <p className="text-xs text-muted-foreground">
                  {models.quality} instead of {models.fast}. Slower and costs more.
                </p>
              </div>
              <Switch id={ids.quality} checked={quality} onCheckedChange={setQuality} />
            </div>
          )}
          <div className="flex items-start justify-between gap-4">
            <div>
              <Label htmlFor={ids.live}>Really call read-only tools</Label>
              <p id={`${ids.live}-help`} className="text-xs text-muted-foreground">
                {overview.liveAllowed
                  ? 'The AI provider sees what your API returns. Tools that change data are never called.'
                  : 'Off for this workspace. An owner can allow it in workspace settings.'}
              </p>
            </div>
            <Switch
              id={ids.live}
              aria-describedby={`${ids.live}-help`}
              checked={goesLive}
              disabled={!overview.liveAllowed}
              onCheckedChange={setLive}
            />
          </div>
          <div aria-live="polite">
            {estimate.data && (
              <p>
                {countOf(estimate.data.tasks, 'task')} with{' '}
                {countOf(estimate.data.tools, 'tool')}, about{' '}
                {estimate.data.tokens.toLocaleString()} tokens. Estimated cost:{' '}
                <strong>
                  {estimate.data.costMicroUsd === null
                    ? 'unknown for this model'
                    : formatMicroUsd(estimate.data.costMicroUsd)}
                </strong>
              </p>
            )}
            {estimate.data && !estimate.data.withinBudget && (
              <p className="text-destructive">
                That’s more than what is left of this month’s AI budget. Try a smaller
                toolset or fewer tasks.
              </p>
            )}
            {estimate.isError && (
              <p className="text-destructive">
                {describeError(estimate.error).description}
              </p>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={start.isPending || estimate.data?.withinBudget === false}
            onClick={() => void submit()}
          >
            {start.isPending ? 'Starting…' : 'Run'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
