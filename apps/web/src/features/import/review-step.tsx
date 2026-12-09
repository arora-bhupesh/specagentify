import {
  type CommitImportInput,
  type ImportDiffItem,
  type ImportPreview,
  type ImportServer,
  MAX_RECOMMENDED_ENABLED_TOOLS,
} from '@specagentify/shared';
import { AlertTriangle, ShieldAlert } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useCreateEnvironment } from '@/features/projects/api';
import { describeError } from '@/lib/error-actions';

/** UI names for the definition parts that changed. */
const fieldLabels: Record<string, string> = {
  description: 'description',
  structuredDescription: 'description',
  inputSchema: 'parameters',
  argMap: 'parameters',
  outputSchema: 'response',
  outputWrap: 'response',
  safety: 'safety',
  tags: 'tags',
  intent: 'intent',
  deprecated: 'deprecation',
  metadata: 'metadata',
  method: 'method',
  canonicalPath: 'path',
  operationId: 'operation id',
};

export function ReviewStep({
  slug,
  preview,
  pending,
  onBack,
  onCommit,
}: {
  slug: string;
  preview: ImportPreview;
  pending: boolean;
  onBack: () => void;
  onCommit: (body: CommitImportInput) => void;
}) {
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [enableNewTools, setEnableNewTools] = useState(true);
  const [search, setSearch] = useState('');
  const searchId = useId();
  const enableId = useId();
  const { counts } = preview;
  const nothingToDo =
    counts.added + counts.changed + counts.removed + counts.reappeared === 0;

  const toggle = (refs: string[], include: boolean) =>
    setExcluded((current) => {
      const next = new Set(current);
      for (const ref of refs) {
        if (include) next.delete(ref);
        else next.add(ref);
      }
      return next;
    });

  const autoEnabled = (item: ImportDiffItem) =>
    item.suggestEnabled && !item.reviewRequired;
  const enabledAfter =
    preview.enabledAfterImport -
    preview.added.filter(
      (i) => autoEnabled(i) && (!enableNewTools || excluded.has(i.ref)),
    ).length;

  const byTag = useMemo(() => {
    const groups = new Map<string, ImportDiffItem[]>();
    const q = search.trim().toLowerCase();
    for (const item of preview.added) {
      const haystack =
        `${item.method} ${item.path} ${item.wireName} ${item.summary ?? ''}`.toLowerCase();
      if (q && !haystack.includes(q)) continue;
      const tag = item.tags[0] ?? 'Other';
      groups.set(tag, [...(groups.get(tag) ?? []), item]);
    }
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [preview.added, search]);

  return (
    <div className="space-y-6">
      <section aria-label="Summary" className="space-y-3">
        <h2 className="text-lg font-semibold">
          {preview.title ?? 'Untitled API'}
          {preview.specVersion && (
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              v{preview.specVersion}
            </span>
          )}
        </h2>
        <div className="flex flex-wrap gap-2 text-sm">
          <Badge variant="success">{counts.added} new</Badge>
          <Badge variant="secondary">{counts.changed} changed</Badge>
          <Badge variant="warning">{counts.removed} removed</Badge>
          {counts.reappeared > 0 && (
            <Badge variant="secondary">{counts.reappeared} back</Badge>
          )}
          <Badge variant="outline">{counts.unchanged} unchanged</Badge>
        </div>
        {nothingToDo && (
          <p className="text-sm text-muted-foreground">
            This spec matches the project’s tools exactly. Importing it changes nothing.
          </p>
        )}
      </section>

      {!preview.hasEnvironment && (
        <EnvironmentPrompt slug={slug} servers={preview.servers} />
      )}

      {enabledAfter > MAX_RECOMMENDED_ENABLED_TOOLS && (
        <p
          role="status"
          className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {enabledAfter} tools would be enabled. Agents choose noticeably worse above{' '}
          {MAX_RECOMMENDED_ENABLED_TOOLS}; leave out what they don’t need.
        </p>
      )}

      {preview.diagnostics.length > 0 && (
        <details className="rounded-md border p-3 text-sm">
          <summary className="cursor-pointer font-medium">
            {preview.diagnostics.length} note
            {preview.diagnostics.length === 1 ? '' : 's'} about the spec
          </summary>
          <ul className="mt-2 space-y-1">
            {preview.diagnostics.slice(0, 50).map((d, i) => (
              <li key={i} className="text-muted-foreground">
                <span className="font-mono text-xs">
                  {d.sourceOperationRef ?? 'spec'}
                </span>{' '}
                — {d.message}
              </li>
            ))}
          </ul>
        </details>
      )}

      {preview.added.length > 0 && (
        <section aria-label="New tools" className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h3 className="font-medium">New tools</h3>
            <div className="flex items-center gap-2">
              <Switch
                id={enableId}
                checked={enableNewTools}
                onCheckedChange={setEnableNewTools}
              />
              <Label htmlFor={enableId} className="text-sm font-normal">
                Enable suggested new tools
              </Label>
            </div>
          </div>
          <div className="max-w-sm space-y-1">
            <Label htmlFor={searchId} className="sr-only">
              Filter new tools
            </Label>
            <Input
              id={searchId}
              type="search"
              placeholder="Filter by path, name or summary"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          {byTag.map(([tag, items]) => (
            <fieldset key={tag} className="rounded-md border">
              <legend className="sr-only">{tag}</legend>
              <div className="flex items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2 text-sm">
                <span className="font-medium">
                  {tag} <span className="text-muted-foreground">({items.length})</span>
                </span>
                <span className="flex gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      toggle(
                        items.map((i) => i.ref),
                        true,
                      )
                    }
                  >
                    All<span className="sr-only"> in {tag}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      toggle(
                        items.map((i) => i.ref),
                        false,
                      )
                    }
                  >
                    None<span className="sr-only"> in {tag}</span>
                  </Button>
                </span>
              </div>
              <ItemList items={items} excluded={excluded} onToggle={toggle} />
            </fieldset>
          ))}
        </section>
      )}

      <Bucket
        title="Changed in the spec"
        hint="Your edits and enabled state are kept; only the generated definition updates."
        items={preview.changed}
        excluded={excluded}
        onToggle={toggle}
      />
      <Bucket
        title="Back in the spec"
        hint="These were removed by an earlier import and come back with their previous state."
        items={preview.reappeared}
        excluded={excluded}
        onToggle={toggle}
      />
      <Bucket
        title="No longer in the spec"
        hint="They will be disabled and marked removed, never deleted. Untick to keep one active."
        items={preview.removed}
        excluded={excluded}
        onToggle={toggle}
      />

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" onClick={onBack}>
          Choose another spec
        </Button>
        <Can permission="import:run">
          <Button
            type="button"
            disabled={pending}
            onClick={() => onCommit({ enableNewTools, excludeRefs: [...excluded] })}
          >
            {pending ? 'Starting…' : nothingToDo ? 'Record import' : 'Import'}
          </Button>
        </Can>
      </div>
    </div>
  );
}

function Bucket({
  title,
  hint,
  items,
  excluded,
  onToggle,
}: {
  title: string;
  hint: string;
  items: ImportDiffItem[];
  excluded: Set<string>;
  onToggle: (refs: string[], include: boolean) => void;
}) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title} className="space-y-2">
      <h3 className="font-medium">
        {title} <span className="text-muted-foreground">({items.length})</span>
      </h3>
      <p className="text-sm text-muted-foreground">{hint}</p>
      <div className="rounded-md border">
        <ItemList items={items} excluded={excluded} onToggle={onToggle} />
      </div>
    </section>
  );
}

function ItemList({
  items,
  excluded,
  onToggle,
}: {
  items: ImportDiffItem[];
  excluded: Set<string>;
  onToggle: (refs: string[], include: boolean) => void;
}) {
  return (
    <ul className="divide-y">
      {items.map((item) => {
        const id = `item-${item.ref}`;
        const fields = [...new Set(item.changedFields.map((f) => fieldLabels[f] ?? f))];
        return (
          <li key={item.ref} className="flex items-start gap-3 px-3 py-2 text-sm">
            <input
              id={id}
              type="checkbox"
              className="mt-1 h-4 w-4 accent-primary"
              checked={!excluded.has(item.ref)}
              onChange={(event) => onToggle([item.ref], event.target.checked)}
            />
            <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
              <span className="font-mono text-xs">
                <span className="font-semibold">{item.method}</span> {item.path}
              </span>
              <span className="block truncate text-muted-foreground">
                {item.summary ?? item.wireName}
              </span>
              {fields.length > 0 && (
                <span className="block text-xs text-muted-foreground">
                  Changed: {fields.join(', ')}
                </span>
              )}
            </label>
            {item.reviewRequired && (
              <Badge
                variant="destructive"
                title="Suspicious text in the spec; review before enabling"
              >
                <ShieldAlert className="h-3 w-3" aria-hidden /> Review required
              </Badge>
            )}
            {item.qualityScore !== null && !item.reviewRequired && (
              <span
                className="text-xs tabular-nums text-muted-foreground"
                title="Definition quality (0–100)"
              >
                {item.qualityScore}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function EnvironmentPrompt({
  slug,
  servers,
}: {
  slug: string;
  servers: ImportServer[];
}) {
  const create = useCreateEnvironment(slug);
  const [added, setAdded] = useState<string | null>(null);
  if (added) {
    return <p className="text-sm text-muted-foreground">Environment added: {added}</p>;
  }
  return (
    <div
      role="status"
      className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950"
    >
      <p className="flex items-start gap-2 font-medium">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        This project has no environment yet, so tool calls will fail until you add a
        base URL.
      </p>
      {servers.length > 0 && (
        <ul className="space-y-1">
          {servers.map((server, index) => (
            <li key={server.url} className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs">{server.url}</span>
              <Can permission="projects:write">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={create.isPending}
                  onClick={async () => {
                    try {
                      await create.mutateAsync({
                        name: index === 0 ? 'production' : `server-${index + 1}`,
                        baseUrl: server.url,
                        extraAllowedHosts: [],
                      });
                      setAdded(server.url);
                      toast.success('Environment added');
                    } catch (error) {
                      const described = describeError(error);
                      toast.error(described.title, {
                        description: described.description,
                      });
                    }
                  }}
                >
                  Add as environment
                </Button>
              </Can>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
