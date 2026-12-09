import type { LayerSource, ToolOverridesPatch } from '@specagentify/shared';
import { canonicalNameSchema } from '@specagentify/shared';
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { isApiError } from '@/lib/api-client';
import { describeError } from '@/lib/error-actions';
import { useUpdateTool } from './api';
import { useToolContext } from './tool-detail-layout';

const sourceLabels: Record<LayerSource, string> = {
  generated: 'From the spec',
  enrichment: 'AI suggestion',
  override: 'Your edit',
};

/** Edit form: each field shows where its value comes from and can be reset. */
export function ToolEdit() {
  const { slug, tool } = useToolContext();
  const update = useUpdateTool(slug, tool.id);
  const ids = {
    name: useId(),
    description: useId(),
    intent: useId(),
    tags: useId(),
    confirm: useId(),
  };
  const [name, setName] = useState(tool.canonicalName);
  const [description, setDescription] = useState(tool.effective.description);
  const [intent, setIntent] = useState(tool.effective.intent);
  const [tags, setTags] = useState(tool.effective.tags.join(', '));
  const confirmation = tool.effective.safety.requiresConfirmation === true;
  const nameError =
    name === tool.canonicalName
      ? null
      : canonicalNameSchema.safeParse(name).error?.issues[0]?.message;

  const send = async (
    patch: { overrides?: ToolOverridesPatch; canonicalName?: string },
    success: string,
  ) => {
    try {
      await update.mutateAsync({ version: tool.version, ...patch });
      toast.success(success);
    } catch (error) {
      if (isApiError(error, 'VERSION_CONFLICT')) {
        toast.error('Someone else changed this tool', {
          description: 'Reload to see their version, then edit again.',
        });
        return;
      }
      const described = describeError(error);
      toast.error(described.title, { description: described.description });
    }
  };

  const saveTexts = () => {
    const overrides: ToolOverridesPatch = {};
    if (description.trim() !== tool.effective.description)
      overrides.description = description.trim();
    if (intent.trim() !== tool.effective.intent) overrides.intent = intent.trim();
    const nextTags = tags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    if (nextTags.join('|') !== tool.effective.tags.join('|')) overrides.tags = nextTags;
    if (Object.keys(overrides).length === 0) return;
    void send({ overrides }, 'Saved');
  };

  const source = (field: string) => (tool.sources[field] ?? 'generated') as LayerSource;
  const reset = (field: keyof ToolOverridesPatch) =>
    void send({ overrides: { [field]: null } }, 'Reset to the spec');

  return (
    <div className="max-w-2xl space-y-8">
      <section aria-labelledby="name-heading" className="space-y-2">
        <h3 id="name-heading" className="font-medium">
          Name
        </h3>
        <Label htmlFor={ids.name} className="sr-only">
          Tool name
        </Label>
        <div className="flex gap-2">
          <Input
            id={ids.name}
            className="font-mono"
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={Boolean(nameError)}
          />
          <Can permission="tools:write">
            <Button
              disabled={
                update.isPending || name === tool.canonicalName || Boolean(nameError)
              }
              onClick={() => void send({ canonicalName: name }, 'Renamed')}
            >
              Rename
            </Button>
          </Can>
        </div>
        {nameError ? (
          <p className="text-sm text-destructive">{nameError}</p>
        ) : (
          <p className="text-sm text-muted-foreground">
            Agents call the tool by its wire name ({tool.wireName}). Renaming breaks
            agents that use the old name.
          </p>
        )}
      </section>

      <section aria-labelledby="text-heading" className="space-y-4">
        <h3 id="text-heading" className="font-medium">
          How agents see it
        </h3>
        <Field
          id={ids.description}
          label="Description"
          source={source('description')}
          onReset={() => reset('description')}
        >
          <Textarea
            id={ids.description}
            rows={5}
            maxLength={1024}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
        <Field
          id={ids.intent}
          label="Intent"
          source={source('intent')}
          onReset={() => reset('intent')}
        >
          <Input
            id={ids.intent}
            className="font-mono"
            value={intent}
            onChange={(e) => setIntent(e.target.value)}
          />
        </Field>
        <Field
          id={ids.tags}
          label="Tags (comma-separated)"
          source={source('tags')}
          onReset={() => reset('tags')}
        >
          <Input id={ids.tags} value={tags} onChange={(e) => setTags(e.target.value)} />
        </Field>
        <Can permission="tools:write">
          <Button disabled={update.isPending} onClick={saveTexts}>
            Save changes
          </Button>
        </Can>
      </section>

      <section aria-labelledby="safety-heading" className="space-y-2">
        <h3 id="safety-heading" className="font-medium">
          Safety
        </h3>
        <div className="flex items-center gap-3">
          <Switch
            id={ids.confirm}
            checked={confirmation}
            disabled={update.isPending}
            onCheckedChange={(on) =>
              void send(
                { overrides: { safety: { requiresConfirmation: on ? true : null } } },
                'Saved',
              )
            }
          />
          <Label htmlFor={ids.confirm} className="font-normal">
            Ask the user to confirm before each call
          </Label>
        </div>
        <p className="text-sm text-muted-foreground">
          {tool.readOnly
            ? 'Read-only: it does not change data.'
            : 'This tool changes data.'}{' '}
          That comes from the HTTP method and can’t be loosened.
        </p>
      </section>

      {tool.source === 'MANUAL' && (
        <p className="text-sm">
          <Link className="underline" to="../manual">
            Edit the endpoint definition
          </Link>{' '}
          (method, path, parameters, body).
        </p>
      )}
    </div>
  );
}

function Field({
  id,
  label,
  source,
  onReset,
  children,
}: {
  id: string;
  label: string;
  source: LayerSource;
  onReset: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        <span className="flex items-center gap-2">
          <Badge variant={source === 'override' ? 'secondary' : 'outline'}>
            {sourceLabels[source]}
          </Badge>
          {source === 'override' && (
            <Can permission="tools:write">
              <Button size="sm" variant="ghost" onClick={onReset}>
                Reset<span className="sr-only"> {label}</span>
              </Button>
            </Can>
          )}
        </span>
      </div>
      {children}
    </div>
  );
}
