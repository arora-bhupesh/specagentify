import {
  type Hook,
  inferJsonSchema,
  READ_METHODS,
  type ToolDetail,
} from '@specagentify/shared';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Can } from '@/components/can';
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
import { Textarea } from '@/components/ui/textarea';
import { useUpdateTool } from '@/features/tools/api';
import { describeError } from '@/lib/error-actions';
import { useHookDryRun, useHooks } from './api';
import { HookList } from './hook-list';

/** Whether a stored hook runs for this tool (mirrors the API's selection). */
function appliesToTool(hook: Hook, tool: ToolDetail): boolean {
  if (!hook.enabled) return false;
  const filter = hook.appliesTo;
  if (!filter) return true;
  const readOnly = READ_METHODS.includes(tool.method.toUpperCase());
  if (filter.tags) {
    const own = new Set(tool.effective.tags.map((t) => t.toLowerCase()));
    if (!filter.tags.some((t) => own.has(t.toLowerCase()))) return false;
  }
  if (filter.safety === 'read' && !readOnly) return false;
  if (filter.safety === 'write' && readOnly) return false;
  return true;
}

/** Runs a sample response through the tool's response hooks, then infers a schema. */
function DeriveSchemaDialog({
  slug,
  tool,
  hooks,
  onOpenChange,
}: {
  slug: string;
  tool: ToolDetail;
  hooks: Hook[];
  onOpenChange: (open: boolean) => void;
}) {
  const id = useId();
  const [sample, setSample] = useState('');
  const [schema, setSchema] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dryRun = useHookDryRun();
  const update = useUpdateTool(slug, tool.id);

  const derive = async () => {
    setError(null);
    let value: unknown;
    try {
      value = JSON.parse(sample);
    } catch {
      setError('Paste a JSON response from the API.');
      return;
    }
    try {
      // One hook at a time, in run order: each takes the previous result.
      for (const hook of hooks) {
        const out = await dryRun.mutateAsync({
          phase: 'POST',
          steps: (hook.steps ?? []) as never,
          sample: value,
        });
        if (out.error) {
          setError(`${hook.name}: ${out.error.message}`);
          return;
        }
        value = out.result;
      }
      setSchema(inferJsonSchema(value) as Record<string, unknown>);
    } catch (e) {
      const described = describeError(e);
      setError(described.description ?? described.title);
    }
  };

  const publish = async () => {
    if (!schema) return;
    try {
      await update.mutateAsync({
        version: tool.version,
        overrides: { hookedOutputSchema: schema },
      });
      toast.success('Output schema published');
      onOpenChange(false);
    } catch (e) {
      const described = describeError(e);
      setError(described.description ?? described.title);
    }
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Derive the output schema</DialogTitle>
          <DialogDescription>
            Paste a real response from the API. It runs through this tool’s{' '}
            {hooks.length} response hook{hooks.length === 1 ? '' : 's'}, and the
            result’s shape becomes the schema agents get. Nothing is sent to the API.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Label htmlFor={id}>Sample response</Label>
          <Textarea
            id={id}
            rows={8}
            className="font-mono text-xs"
            value={sample}
            onChange={(e) => setSample(e.target.value)}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={dryRun.isPending || !sample.trim()}
            onClick={() => void derive()}
          >
            Derive schema
          </Button>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {schema && (
            <pre
              aria-label="Derived schema"
              className="max-h-64 overflow-auto rounded-md border bg-muted/40 p-2 text-xs"
            >
              <code>{JSON.stringify(schema, null, 2)}</code>
            </pre>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!schema || update.isPending} onClick={() => void publish()}>
            Publish schema
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A tool's hooks and, while response hooks apply, its published output schema. */
export function ToolHooks({
  slug,
  projectId,
  tool,
}: {
  slug: string;
  projectId: string | undefined;
  tool: ToolDetail;
}) {
  const responseHooks = useHooks({ toolId: tool.id, phase: 'POST' });
  const update = useUpdateTool(slug, tool.id);
  const [deriving, setDeriving] = useState(false);
  const applying = (responseHooks.data ?? []).filter((h) => appliesToTool(h, tool));
  const derived = tool.overrides.hookedOutputSchema;

  const clear = async () => {
    try {
      await update.mutateAsync({
        version: tool.version,
        overrides: { hookedOutputSchema: null },
      });
      toast.success('Output schema removed');
    } catch (e) {
      const described = describeError(e);
      toast.error(described.title, { description: described.description });
    }
  };

  return (
    <section
      aria-labelledby="tool-hooks-heading"
      className="space-y-2 rounded-md border p-3"
    >
      <h3 id="tool-hooks-heading" className="font-medium">
        Hooks
      </h3>
      <HookList
        compact
        query={{ toolId: tool.id }}
        defaults={{ scope: 'TOOL', projectId, toolId: tool.id }}
        emptyText="None apply to this tool."
      />
      {applying.length > 0 && (
        <div className="space-y-2 border-t pt-2 text-sm">
          <p>
            {derived
              ? 'Response hooks reshape the output. Agents get the output schema you derived.'
              : 'Response hooks reshape the output, so agents get no output schema for it.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <Can permission="tools:write">
              <Button size="sm" variant="outline" onClick={() => setDeriving(true)}>
                Derive output schema from sample
              </Button>
            </Can>
            {derived ? (
              <Can permission="tools:write">
                <Button size="sm" variant="ghost" onClick={() => void clear()}>
                  Remove schema
                </Button>
              </Can>
            ) : null}
          </div>
        </div>
      )}
      {deriving && (
        <DeriveSchemaDialog
          slug={slug}
          tool={tool}
          hooks={applying}
          onOpenChange={(open) => !open && setDeriving(false)}
        />
      )}
    </section>
  );
}
