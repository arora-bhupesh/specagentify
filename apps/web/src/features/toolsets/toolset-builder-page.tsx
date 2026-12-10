import {
  type ProjectDetail,
  slugify,
  type Toolset,
  type ToolsetPreviewInput,
  type ToolsetRule,
} from '@specagentify/shared';
import { ArrowLeft, Trash2 } from 'lucide-react';
import { type FormEvent, useEffect, useId, useMemo, useState } from 'react';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { ErrorState } from '@/components/error-state';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { usePermission } from '@/features/workspaces/workspace-context';
import { isApiError } from '@/lib/api-client';
import { describeError } from '@/lib/error-actions';
import {
  useCreateToolset,
  useDeleteToolset,
  useToolCatalog,
  useToolset,
  useToolsetPreview,
  useUpdateToolset,
} from './api';

type Draft = {
  name: string;
  slug: string;
  description: string;
  instructions: string;
  tags: string[];
  readOnly: boolean;
  pattern: string;
  picks: string[];
};

function draftOf(toolset: Toolset | undefined): Draft {
  const rules = toolset?.rules ?? [];
  const tagRule = rules.find((r) => r.type === 'tag');
  const globRule = rules.find((r) => r.type === 'nameGlob');
  return {
    name: toolset?.name ?? '',
    slug: toolset?.slug ?? '',
    description: toolset?.description ?? '',
    instructions: toolset?.instructions ?? '',
    tags: tagRule?.type === 'tag' ? tagRule.anyOf : [],
    readOnly: rules.some((r) => r.type === 'safety'),
    pattern: globRule?.type === 'nameGlob' ? globRule.pattern : '',
    picks: toolset?.toolIds ?? [],
  };
}

function rulesOf(draft: Draft): ToolsetRule[] {
  const rules: ToolsetRule[] = [];
  if (draft.tags.length) rules.push({ type: 'tag', anyOf: draft.tags });
  if (draft.readOnly) rules.push({ type: 'safety', value: 'readOnly' });
  if (draft.pattern.trim())
    rules.push({ type: 'nameGlob', pattern: draft.pattern.trim() });
  return rules;
}

/** The value, once it has stopped changing for `ms`. */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** `/projects/:slug/toolsets/new` and `/projects/:slug/toolsets/:toolsetSlug`. */
export function ToolsetBuilderPage() {
  const project = useOutletContext<ProjectDetail>();
  const { toolsetSlug } = useParams();
  const existing = useToolset(project.slug, toolsetSlug);

  if (toolsetSlug && existing.isPending) {
    return <Skeleton className="h-96 w-full" aria-label="Loading toolset" />;
  }
  if (toolsetSlug && existing.isError) {
    return (
      <ErrorState error={existing.error} onRetry={() => void existing.refetch()} />
    );
  }
  return (
    <ToolsetForm
      key={existing.data?.version ?? 'new'}
      project={project}
      toolset={existing.data}
    />
  );
}

function ToolsetForm({
  project,
  toolset,
}: {
  project: ProjectDetail;
  toolset: Toolset | undefined;
}) {
  const navigate = useNavigate();
  const canEdit = usePermission('tools:write');
  const [draft, setDraft] = useState<Draft>(() => draftOf(toolset));
  const [slugTouched, setSlugTouched] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const ids = {
    name: useId(),
    slug: useId(),
    description: useId(),
    instructions: useId(),
    pattern: useId(),
    readOnly: useId(),
    search: useId(),
  };
  const create = useCreateToolset(project.slug);
  const update = useUpdateToolset(project.slug, toolset?.slug ?? '');
  const remove = useDeleteToolset(project.slug);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const rules = useMemo(() => rulesOf(draft), [draft]);
  const previewInput = useDebounced<ToolsetPreviewInput>(
    useMemo(() => ({ rules, toolIds: draft.picks }), [rules, draft.picks]),
    300,
  );
  const preview = useToolsetPreview(project.slug, previewInput);
  const catalog = useToolCatalog(project.slug);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const common = {
      name: draft.name,
      description: draft.description.trim() || null,
      instructions: draft.instructions.trim() || null,
      rules,
      toolIds: draft.picks,
    };
    try {
      if (toolset) {
        await update.mutateAsync({ version: toolset.version, ...common });
        toast.success('Toolset saved');
      } else {
        const created = await create.mutateAsync({ ...common, slug: draft.slug });
        toast.success(`Created ${created.name}`);
        navigate(`/projects/${project.slug}/toolsets/${created.slug}`, {
          replace: true,
        });
      }
      setErrors([]);
    } catch (error) {
      const described = describeError(error);
      const fields = isApiError(error) ? Object.values(error.fieldErrors).flat() : [];
      setErrors(fields.length ? fields : [described.description ?? described.title]);
    }
  };

  const confirmRemove = async () => {
    try {
      await remove.mutateAsync(toolset!.slug);
      toast.success(`Deleted ${toolset!.name}`);
      navigate(`/projects/${project.slug}/toolsets`);
    } catch (error) {
      setConfirmDelete(false);
      if (isApiError(error, 'TOOLSET_IN_USE')) {
        setErrors([
          'API keys are limited to this toolset. Edit or revoke them on the API keys page first.',
        ]);
      } else {
        const described = describeError(error);
        setErrors([described.description ?? described.title]);
      }
    }
  };

  const pending = create.isPending || update.isPending;
  const availableTags =
    preview.data?.availableTags ?? catalog.data?.availableTags ?? [];

  return (
    <form className="space-y-4" onSubmit={(e) => void submit(e)} noValidate>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" size="sm" asChild>
          <Link to={`/projects/${project.slug}/toolsets`}>
            <ArrowLeft aria-hidden /> Toolsets
          </Link>
        </Button>
        {toolset && (
          <Can permission="tools:write">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 aria-hidden /> Delete
            </Button>
          </Can>
        )}
      </div>

      <div className="grid min-w-0 gap-6 lg:grid-cols-5">
        <div className="min-w-0 space-y-6 lg:col-span-3">
          <Card>
            <CardHeader>
              <CardTitle as="h2" className="text-base">
                {toolset ? `Edit ${toolset.name}` : 'New toolset'}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1">
                <Label htmlFor={ids.name}>Name</Label>
                <Input
                  id={ids.name}
                  value={draft.name}
                  placeholder="Support bot"
                  disabled={!canEdit}
                  onChange={(e) => {
                    const name = e.target.value;
                    setDraft((current) => ({
                      ...current,
                      name,
                      slug: toolset || slugTouched ? current.slug : slugify(name),
                    }));
                  }}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={ids.slug}>URL slug</Label>
                <Input
                  id={ids.slug}
                  value={draft.slug}
                  readOnly={Boolean(toolset)}
                  disabled={!canEdit}
                  aria-describedby={`${ids.slug}-hint`}
                  className="font-mono"
                  onChange={(e) => {
                    setSlugTouched(true);
                    set('slug', e.target.value);
                  }}
                />
                <p id={`${ids.slug}-hint`} className="text-xs text-muted-foreground">
                  {toolset
                    ? 'Fixed: clients have this URL configured.'
                    : `Endpoint: /mcp/${project.slug}/${draft.slug || '…'} (can’t be changed later)`}
                </p>
              </div>
              <div className="space-y-1">
                <Label htmlFor={ids.description}>Description (optional)</Label>
                <Input
                  id={ids.description}
                  value={draft.description}
                  disabled={!canEdit}
                  onChange={(e) => set('description', e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={ids.instructions}>
                  Instructions for agents (optional)
                </Label>
                <Textarea
                  id={ids.instructions}
                  rows={3}
                  value={draft.instructions}
                  disabled={!canEdit}
                  aria-describedby={`${ids.instructions}-hint`}
                  onChange={(e) => set('instructions', e.target.value)}
                />
                <p
                  id={`${ids.instructions}-hint`}
                  className="text-xs text-muted-foreground"
                >
                  Added to what the agent reads when it connects, e.g. “Use these tools
                  to answer order questions”.
                </p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle as="h2" className="text-base">
                Include tools by rule
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              <p className="text-muted-foreground">
                Tools must match every rule you set. Rule-based toolsets pick up new
                tools when you re-import the spec.
              </p>
              <fieldset className="space-y-2">
                <legend className="font-medium">Tags (any of)</legend>
                {availableTags.length === 0 ? (
                  <p className="text-muted-foreground">
                    This project’s tools have no tags.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {availableTags.map((tag) => {
                      const on = draft.tags.some(
                        (t) => t.toLowerCase() === tag.toLowerCase(),
                      );
                      return (
                        <Button
                          key={tag}
                          type="button"
                          size="sm"
                          variant={on ? 'default' : 'outline'}
                          aria-pressed={on}
                          disabled={!canEdit}
                          onClick={() =>
                            set(
                              'tags',
                              on
                                ? draft.tags.filter(
                                    (t) => t.toLowerCase() !== tag.toLowerCase(),
                                  )
                                : [...draft.tags, tag],
                            )
                          }
                        >
                          {tag}
                        </Button>
                      );
                    })}
                  </div>
                )}
              </fieldset>
              <div className="flex items-center gap-2">
                <Switch
                  id={ids.readOnly}
                  checked={draft.readOnly}
                  disabled={!canEdit}
                  onCheckedChange={(on) => set('readOnly', on)}
                />
                <Label htmlFor={ids.readOnly}>Read-only tools only</Label>
              </div>
              <div className="space-y-1">
                <Label htmlFor={ids.pattern}>Name pattern</Label>
                <Input
                  id={ids.pattern}
                  value={draft.pattern}
                  placeholder="orders_*"
                  className="font-mono"
                  disabled={!canEdit}
                  aria-describedby={`${ids.pattern}-hint`}
                  onChange={(e) => set('pattern', e.target.value)}
                />
                <p id={`${ids.pattern}-hint`} className="text-xs text-muted-foreground">
                  Matches the tool’s name without the project prefix. * = anything, ? =
                  one character.
                </p>
              </div>
            </CardContent>
          </Card>

          <ToolPicker
            tools={catalog.data?.tools ?? []}
            loading={catalog.isPending}
            picks={draft.picks}
            disabled={!canEdit}
            searchId={ids.search}
            onChange={(picks) => set('picks', picks)}
          />
        </div>

        <div className="min-w-0 space-y-4 lg:col-span-2">
          <Card className="lg:sticky lg:top-4">
            <CardHeader>
              <CardTitle as="h2" className="text-base">
                What the agent sees
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm" aria-live="polite">
              {preview.isError ? (
                <ErrorState
                  error={preview.error}
                  onRetry={() => void preview.refetch()}
                />
              ) : !preview.data ? (
                <Skeleton className="h-24 w-full" aria-label="Loading preview" />
              ) : (
                <>
                  <p className="text-2xl font-semibold tabular-nums">
                    {preview.data.count} {preview.data.count === 1 ? 'tool' : 'tools'}
                  </p>
                  <p className="text-muted-foreground">
                    {preview.data.readOnlyCount} read-only
                    {preview.data.averageQuality !== null &&
                      ` · average quality ${preview.data.averageQuality}/100`}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    A key without “change data” rights only sees the read-only ones.
                  </p>
                  <ol className="max-h-[28rem] space-y-2 overflow-y-auto">
                    {preview.data.tools.map((tool) => (
                      <li key={tool.id} className="rounded-md border p-2">
                        <div className="flex items-center justify-between gap-2">
                          <code className="truncate text-xs">{tool.wireName}</code>
                          <Badge variant="outline">
                            {tool.via === 'pick'
                              ? 'picked'
                              : tool.via === 'rule'
                                ? 'rule'
                                : 'both'}
                          </Badge>
                        </div>
                        <p className="line-clamp-2 text-xs text-muted-foreground">
                          {tool.description}
                        </p>
                      </li>
                    ))}
                  </ol>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      {errors.length > 0 && (
        <ul role="alert" className="list-disc pl-5 text-sm text-destructive">
          {errors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      )}
      <Can permission="tools:write">
        <Button type="submit" disabled={pending || !draft.name.trim() || !draft.slug}>
          {pending ? 'Saving…' : toolset ? 'Save toolset' : 'Create toolset'}
        </Button>
      </Can>

      {toolset && (
        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={`Delete ${toolset.name}?`}
          description={`Agents using /mcp/${project.slug}/${toolset.slug} lose access. The tools themselves stay.`}
          confirmLabel="Delete toolset"
          destructive
          pending={remove.isPending}
          onConfirm={confirmRemove}
        />
      )}
    </form>
  );
}

function ToolPicker({
  tools,
  loading,
  picks,
  disabled,
  searchId,
  onChange,
}: {
  tools: Array<{ id: string; wireName: string; description: string }>;
  loading: boolean;
  picks: string[];
  disabled: boolean;
  searchId: string;
  onChange: (picks: string[]) => void;
}) {
  const [query, setQuery] = useState('');
  const picked = new Set(picks);
  const q = query.trim().toLowerCase();
  const shown = q
    ? tools.filter(
        (t) =>
          t.wireName.toLowerCase().includes(q) ||
          t.description.toLowerCase().includes(q),
      )
    : tools;
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="text-base">
          Add tools by hand
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Picked tools are always included, whatever the rules say. {picks.length}{' '}
          picked.
        </p>
        <div className="space-y-1">
          <Label htmlFor={searchId}>Search tools</Label>
          <Input
            id={searchId}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        {loading ? (
          <Skeleton className="h-24 w-full" aria-label="Loading tools" />
        ) : (
          <ul className="max-h-72 divide-y overflow-y-auto rounded-md border">
            {shown.map((tool) => (
              <li key={tool.id} className="px-3 py-1.5">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={picked.has(tool.id)}
                    disabled={disabled}
                    onChange={(e) =>
                      onChange(
                        e.target.checked
                          ? [...picks, tool.id]
                          : picks.filter((id) => id !== tool.id),
                      )
                    }
                  />
                  <code className="truncate text-xs">{tool.wireName}</code>
                </label>
              </li>
            ))}
            {shown.length === 0 && (
              <li className="px-3 py-2 text-muted-foreground">No tools match.</li>
            )}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
