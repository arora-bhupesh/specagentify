import {
  type CreateHookInput,
  type Hook,
  type HookDryRunResult,
  type HookPhase,
  hookPhaseLabels,
  hookPhases,
  type PolicyAppliesTo,
  type PolicyScope,
} from '@specagentify/shared';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useProjects } from '@/features/projects/api';
import { useToolCatalog } from '@/features/toolsets/api';
import { isApiError } from '@/lib/api-client';
import { describeError } from '@/lib/error-actions';
import { useCreateHook, useHookDryRun, useUpdateHook } from './api';
import { type DraftStep, selectClass, StepEditor } from './step-editor';

type Placement = 'all' | 'write' | 'read' | 'tags';

export type HookDefaults = {
  scope?: PolicyScope;
  projectId?: string;
  toolId?: string;
};

const sampleFor: Record<HookPhase, string> = {
  PRE: JSON.stringify({ args: { q: 'shoes' }, headers: {}, query: {} }, null, 2),
  POST: JSON.stringify({ data: [{ id: 1, email: 'a@example.com' }] }, null, 2),
  ERROR: JSON.stringify(
    { status: 422, body: { error: { message: 'name is taken' } } },
    null,
    2,
  ),
};

const splitTags = (text: string) =>
  text
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);

function ToolPicker({
  id,
  slug,
  value,
  onChange,
}: {
  id: string;
  slug: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const catalog = useToolCatalog(slug);
  const tools = catalog.data?.tools ?? [];
  return (
    <select
      id={id}
      className={selectClass}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{catalog.isPending ? 'Loading tools…' : 'Choose…'}</option>
      {value && !tools.some((t) => t.id === value) && (
        <option value={value}>This tool</option>
      )}
      {tools.map((t) => (
        <option key={t.id} value={t.id}>
          {t.wireName}
        </option>
      ))}
    </select>
  );
}

/** Before/after for the steps being edited, on a sample. */
function DryRunPanel({ phase, steps }: { phase: HookPhase; steps: unknown }) {
  const id = useId();
  const [sample, setSample] = useState(sampleFor[phase]);
  const [result, setResult] = useState<HookDryRunResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dryRun = useHookDryRun();
  const run = async () => {
    setError(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(sample);
    } catch {
      setError('The sample isn’t valid JSON.');
      return;
    }
    try {
      setResult(
        await dryRun.mutateAsync({ phase, steps: steps as never, sample: parsed }),
      );
    } catch (e) {
      const fields = isApiError(e) ? Object.values(e.fieldErrors).flat() : [];
      const described = describeError(e);
      setError(fields[0] ?? described.description ?? described.title);
    }
  };
  return (
    <section
      aria-labelledby={`${id}-heading`}
      className="space-y-2 rounded-md border p-3"
    >
      <h4 id={`${id}-heading`} className="text-sm font-medium">
        Try it on a sample
      </h4>
      <Label htmlFor={`${id}-sample`} className="sr-only">
        Sample
      </Label>
      <Textarea
        id={`${id}-sample`}
        rows={5}
        className="font-mono text-xs"
        value={sample}
        onChange={(e) => setSample(e.target.value)}
      />
      <Button
        size="sm"
        variant="outline"
        onClick={() => void run()}
        disabled={dryRun.isPending}
      >
        Run on sample
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {result && (
        <div className="space-y-2" aria-live="polite">
          {result.error && (
            <p className="text-sm text-destructive">
              {result.error.code}: {result.error.message}
            </p>
          )}
          <div>
            <p className="text-xs text-muted-foreground">After</p>
            <pre className="max-h-48 overflow-auto rounded bg-muted/40 p-2 text-xs">
              <code>{JSON.stringify(result.result, null, 2)}</code>
            </pre>
          </div>
          <ul className="space-y-0.5 text-xs" aria-label="What each step did">
            {result.trace.map((row, index) => (
              <li key={index}>
                Step {row.step + 1} ({row.type}):{' '}
                <span
                  className={row.outcome === 'applied' ? '' : 'text-muted-foreground'}
                >
                  {row.outcome}
                </span>{' '}
                — {row.note}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** Create or edit a hook. Phase, scope and target are fixed once created. */
export function HookDialog({
  hook,
  defaults = {},
  onOpenChange,
}: {
  hook: Hook | null;
  defaults?: HookDefaults;
  onOpenChange: (open: boolean) => void;
}) {
  const editing = hook !== null;
  const ids = {
    name: useId(),
    phase: useId(),
    scope: useId(),
    project: useId(),
    tool: useId(),
    placement: useId(),
    tags: useId(),
    priority: useId(),
    json: useId(),
  };
  const applies = hook?.appliesTo;
  const [name, setName] = useState(hook?.name ?? '');
  const [phase, setPhase] = useState<HookPhase>(hook?.phase ?? 'PRE');
  const [scope, setScope] = useState<PolicyScope>(
    hook?.scope ?? defaults.scope ?? 'ACCOUNT',
  );
  const [projectId, setProjectId] = useState(
    hook?.projectId ?? defaults.projectId ?? '',
  );
  const [toolId, setToolId] = useState(hook?.toolId ?? defaults.toolId ?? '');
  const [placement, setPlacement] = useState<Placement>(
    applies?.tags ? 'tags' : (applies?.safety ?? 'all'),
  );
  const [tags, setTags] = useState(applies?.tags?.join(', ') ?? '');
  const [priority, setPriority] = useState(String(hook?.priority ?? 100));
  const [enabled, setEnabled] = useState(hook?.enabled ?? true);
  const [steps, setSteps] = useState<DraftStep[]>(
    (hook?.steps as DraftStep[] | null) ?? [],
  );
  const [jsonMode, setJsonMode] = useState(editing && hook.steps === null);
  const [json, setJson] = useState(() => JSON.stringify(hook?.steps ?? [], null, 2));
  const [errors, setErrors] = useState<string[]>([]);
  const projects = useProjects();
  const projectList = projects.data?.pages.flatMap((page) => page.items) ?? [];
  const projectSlug = projectList.find((p) => p.id === projectId)?.slug ?? '';
  const create = useCreateHook();
  const update = useUpdateHook();

  /** The steps to send: from the builder, or parsed from JSON. */
  const currentSteps = (): unknown => {
    if (!jsonMode) return steps;
    try {
      return JSON.parse(json);
    } catch {
      return undefined;
    }
  };
  const toggleJson = () => {
    if (jsonMode) {
      const parsed = currentSteps();
      if (!Array.isArray(parsed)) {
        setErrors(['The steps aren’t a valid JSON list.']);
        return;
      }
      setSteps(parsed as DraftStep[]);
    } else {
      setJson(JSON.stringify(steps, null, 2));
    }
    setErrors([]);
    setJsonMode(!jsonMode);
  };
  const appliesTo: PolicyAppliesTo | null =
    scope === 'TOOL' || placement === 'all'
      ? null
      : placement === 'tags'
        ? { tags: splitTags(tags) }
        : { safety: placement };

  const submit = async () => {
    const parsedSteps = currentSteps();
    if (parsedSteps === undefined) {
      setErrors(['The steps aren’t valid JSON.']);
      return;
    }
    const common = {
      name,
      steps: parsedSteps as CreateHookInput['steps'],
      priority: Number(priority),
      enabled,
    };
    try {
      if (hook) {
        await update.mutateAsync({
          id: hook.id,
          body: {
            version: hook.version,
            ...common,
            ...(scope !== 'TOOL' ? { appliesTo } : {}),
          },
        });
        toast.success('Hook saved');
      } else {
        await create.mutateAsync({
          scope,
          phase,
          ...(scope !== 'ACCOUNT' ? { projectId } : {}),
          ...(scope === 'TOOL' ? { toolId } : {}),
          ...(appliesTo ? { appliesTo } : {}),
          ...common,
        });
        toast.success(`Created ${name}`);
      }
      onOpenChange(false);
    } catch (error) {
      const fields = isApiError(error)
        ? Object.entries(error.fieldErrors).flatMap(([field, messages]) =>
            messages.map((m) =>
              field.startsWith('steps.')
                ? `Step ${Number(field.split('.')[1]) + 1}: ${m}`
                : m,
            ),
          )
        : [];
      const described = describeError(error);
      setErrors(fields.length ? fields : [described.description ?? described.title]);
    }
  };
  const pending = create.isPending || update.isPending;

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit ${hook.name}` : 'New hook'}</DialogTitle>
          <DialogDescription>
            Hooks change requests before they reach your API, reshape what agents get
            back, or rewrite errors. Credentials always win over hooks.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={ids.name}>Name</Label>
              <Input
                id={ids.name}
                value={name}
                placeholder="Tenant header"
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={ids.phase}>When</Label>
              <select
                id={ids.phase}
                className={selectClass}
                value={phase}
                disabled={editing}
                onChange={(e) => {
                  setPhase(e.target.value as HookPhase);
                  setSteps([]);
                  setJson('[]');
                }}
              >
                {hookPhases.map((p) => (
                  <option key={p} value={p}>
                    {hookPhaseLabels[p]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={ids.scope}>Applies at</Label>
              <select
                id={ids.scope}
                className={selectClass}
                value={scope}
                disabled={editing}
                onChange={(e) => setScope(e.target.value as PolicyScope)}
              >
                <option value="ACCOUNT">Whole workspace</option>
                <option value="PROJECT">One project</option>
                <option value="TOOL">One tool</option>
              </select>
            </div>
            {scope !== 'ACCOUNT' && (
              <div className="space-y-1">
                <Label htmlFor={ids.project}>Project</Label>
                <select
                  id={ids.project}
                  className={selectClass}
                  value={projectId}
                  disabled={editing}
                  onChange={(e) => {
                    setProjectId(e.target.value);
                    setToolId('');
                  }}
                >
                  <option value="">Choose…</option>
                  {projectId && !projectList.some((p) => p.id === projectId) && (
                    <option value={projectId}>
                      {hook?.projectName ?? 'This project'}
                    </option>
                  )}
                  {projectList.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          {scope === 'TOOL' ? (
            <div className="space-y-1">
              <Label htmlFor={ids.tool}>Tool</Label>
              {editing || !projectSlug ? (
                <select id={ids.tool} className={selectClass} value={toolId} disabled>
                  <option value={hook?.toolId ?? toolId}>
                    {hook?.toolName ??
                      (toolId ? 'This tool' : 'Choose a project first')}
                  </option>
                </select>
              ) : (
                <ToolPicker
                  id={ids.tool}
                  slug={projectSlug}
                  value={toolId}
                  onChange={setToolId}
                />
              )}
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor={ids.placement}>On which tools</Label>
                <select
                  id={ids.placement}
                  className={selectClass}
                  value={placement}
                  onChange={(e) => setPlacement(e.target.value as Placement)}
                >
                  <option value="all">All tools</option>
                  <option value="write">Tools that change data</option>
                  <option value="read">Read-only tools</option>
                  <option value="tags">Tools with these tags</option>
                </select>
              </div>
              {placement === 'tags' && (
                <div className="space-y-1">
                  <Label htmlFor={ids.tags}>Tags (comma-separated)</Label>
                  <Input
                    id={ids.tags}
                    value={tags}
                    onChange={(e) => setTags(e.target.value)}
                  />
                </div>
              )}
            </div>
          )}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-medium">Steps</h3>
              <Button size="sm" variant="ghost" onClick={toggleJson}>
                {jsonMode ? 'Use the step builder' : 'Edit as JSON'}
              </Button>
            </div>
            {jsonMode ? (
              <>
                <Label htmlFor={ids.json} className="sr-only">
                  Steps as JSON
                </Label>
                <Textarea
                  id={ids.json}
                  rows={8}
                  className="font-mono text-xs"
                  value={json}
                  onChange={(e) => setJson(e.target.value)}
                />
              </>
            ) : (
              <StepEditor phase={phase} steps={steps} onChange={setSteps} />
            )}
          </div>
          <DryRunPanel
            key={phase}
            phase={phase}
            steps={jsonMode ? currentSteps() : steps}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={ids.priority}>Priority (higher runs first)</Label>
              <Input
                id={ids.priority}
                type="number"
                min={0}
                max={1000}
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              />
            </div>
            <label className="flex items-center gap-2 self-end pb-2 text-sm">
              <input
                type="checkbox"
                className="size-4"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              On
            </label>
          </div>
          {errors.length > 0 && (
            <div role="alert">
              <ul className="space-y-1 text-sm text-destructive">
                {errors.map((message, index) => (
                  <li key={index}>{message}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={pending || !name.trim()}>
            {editing ? 'Save hook' : 'Create hook'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
