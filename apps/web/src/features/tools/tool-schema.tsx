import { useState } from 'react';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { usePermission } from '@/features/workspaces/workspace-context';
import { describeError } from '@/lib/error-actions';
import { useUpdateTool } from './api';
import { SchemaTree } from './schema-tree';
import { useToolContext } from './tool-detail-layout';

export function ToolSchema() {
  const { slug, tool } = useToolContext();
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section aria-labelledby="input-heading" className="space-y-2">
        <h3 id="input-heading" className="font-medium">
          Parameters
        </h3>
        <p className="text-sm text-muted-foreground">
          Clear descriptions help agents fill these in correctly.
        </p>
        <SchemaTree
          label="Parameters"
          schema={tool.effective.mcpInputSchema}
          renderDescription={(name, description) => (
            <ArgDescription
              key={`${name}:${tool.version}`}
              slug={slug}
              name={name}
              description={description}
            />
          )}
        />
      </section>
      <section aria-labelledby="output-heading" className="space-y-2">
        <h3 id="output-heading" className="font-medium">
          Response
        </h3>
        <SchemaTree label="Response fields" schema={tool.effective.mcpOutputSchema} />
      </section>
    </div>
  );
}

function ArgDescription({
  slug,
  name,
  description,
}: {
  slug: string;
  name: string;
  description: string | undefined;
}) {
  const { tool } = useToolContext();
  const update = useUpdateTool(slug, tool.id);
  const canEdit = usePermission('tools:write');
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(description ?? '');
  const overridden = Boolean(
    (tool.overrides.argDescriptions as Record<string, string> | undefined)?.[name],
  );

  const save = async (next: string | null) => {
    try {
      await update.mutateAsync({
        version: tool.version,
        overrides: { argDescriptions: { [name]: next } },
      });
      setEditing(false);
    } catch (error) {
      const described = describeError(error);
      toast.error(described.title, { description: described.description });
    }
  };

  if (!editing) {
    return (
      <div className="flex items-start gap-2">
        <p className="flex-1 text-muted-foreground">
          {description || 'No description'}
        </p>
        {canEdit && (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Edit description of ${name}`}
            onClick={() => setEditing(true)}
          >
            Edit
          </Button>
        )}
        {overridden && (
          <Can permission="tools:write">
            <Button
              size="sm"
              variant="ghost"
              disabled={update.isPending}
              onClick={() => void save(null)}
            >
              Reset<span className="sr-only"> description of {name}</span>
            </Button>
          </Can>
        )}
      </div>
    );
  }
  return (
    <div className="mt-1 space-y-2">
      <Textarea
        aria-label={`Description of ${name}`}
        rows={2}
        maxLength={1024}
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={update.isPending || !value.trim()}
          onClick={() => void save(value.trim())}
        >
          Save
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
