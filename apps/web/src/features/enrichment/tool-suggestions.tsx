import type { ToolSummary } from '@specagentify/shared';
import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Can } from '@/components/can';
import { Button } from '@/components/ui/button';
import { useEnrichmentStatus, useLatestRun } from './api';
import { RunDialog } from './run-dialog';
import { RunProgress } from './run-progress';
import { SuggestionList } from './suggestion-list';

/** One tool's suggestions, on its page. Absent when AI isn't in use. */
export function ToolSuggestions({ slug, tool }: { slug: string; tool: ToolSummary }) {
  const ai = useEnrichmentStatus(slug);
  if (!ai.usable && tool.pendingSuggestions === 0) return null;
  return <Section slug={slug} tool={tool} usable={ai.usable} />;
}

function Section({
  slug,
  tool,
  usable,
}: {
  slug: string;
  tool: ToolSummary;
  usable: boolean;
}) {
  const { latest, active } = useLatestRun(slug);
  const [running, setRunning] = useState(false);
  // The server only sends tools that are enabled and not waiting for review.
  const eligible = tool.enabled && !tool.reviewRequired;

  return (
    <section aria-labelledby="suggestions-heading" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="suggestions-heading" className="font-medium">
          AI suggestions
        </h3>
        {usable && (
          <Can permission="tools:write">
            <Button
              size="sm"
              variant="outline"
              disabled={active || !eligible}
              title={eligible ? undefined : 'Enable the tool first'}
              onClick={() => setRunning(true)}
            >
              <Sparkles aria-hidden /> Suggest improvements
            </Button>
          </Can>
        )}
      </div>
      {active && <RunProgress run={latest} />}
      <SuggestionList
        slug={slug}
        status="PENDING"
        toolId={tool.id}
        empty={<p className="text-sm text-muted-foreground">Nothing to review.</p>}
      />
      <RunDialog
        slug={slug}
        toolIds={[tool.id]}
        open={running}
        onOpenChange={setRunning}
      />
    </section>
  );
}
