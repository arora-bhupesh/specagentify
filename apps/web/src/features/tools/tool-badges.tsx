import type { ToolSummary } from '@specagentify/shared';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { describeError } from '@/lib/error-actions';
import { useUpdateTool } from './api';

export function ToolBadges({ tool }: { tool: ToolSummary }) {
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      <Badge variant="outline">{tool.readOnly ? 'Read-only' : 'Changes data'}</Badge>
      {tool.source === 'MANUAL' && <Badge variant="secondary">Manual</Badge>}
      {tool.removedFromSpecAt && <Badge variant="warning">Removed from spec</Badge>}
      {tool.deprecated && <Badge variant="outline">Deprecated</Badge>}
      {tool.reviewRequired && <Badge variant="destructive">Review required</Badge>}
      {tool.pendingSuggestions > 0 && (
        <Badge variant="secondary">
          {tool.pendingSuggestions} suggestion{tool.pendingSuggestions === 1 ? '' : 's'}
        </Badge>
      )}
    </div>
  );
}

/** Per-row enable toggle; uses the row's version for optimistic concurrency. */
export function EnabledSwitch({ slug, tool }: { slug: string; tool: ToolSummary }) {
  const update = useUpdateTool(slug, tool.id);
  const blocked = tool.reviewRequired || tool.removedFromSpecAt !== null;
  const label = `${tool.enabled ? 'Disable' : 'Enable'} ${tool.wireName}`;
  return (
    <Can permission="tools:write">
      <Switch
        aria-label={label}
        title={
          blocked && !tool.enabled
            ? tool.reviewRequired
              ? 'Review it first'
              : 'No longer in the spec'
            : undefined
        }
        checked={tool.enabled}
        disabled={update.isPending || (blocked && !tool.enabled)}
        onCheckedChange={async (enabled) => {
          try {
            await update.mutateAsync({ version: tool.version, enabled });
          } catch (error) {
            const described = describeError(error);
            toast.error(described.title, { description: described.description });
          }
        }}
      />
    </Can>
  );
}
