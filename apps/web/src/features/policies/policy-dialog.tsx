import {
  type CreatePolicyInput,
  type Guardrail,
  type GuardrailType,
  guardrailTypeLabels,
  isDescriptionBound,
  MAX_GUARDRAIL_REASON,
  MAX_POLICY_CONTENT,
  MAX_POLICY_TOOL_BLOCK,
  type Policy,
  type PolicyAppliesTo,
  type PolicyKind,
  type PolicyScope,
  renderPolicyLine,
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
import { useApiKeys } from '@/features/api-keys/api';
import { useProjects } from '@/features/projects/api';
import { useToolCatalog, useToolsets } from '@/features/toolsets/api';
import { usePermission } from '@/features/workspaces/workspace-context';
import { isApiError } from '@/lib/api-client';
import { describeError } from '@/lib/error-actions';
import { useCreatePolicy, useUpdatePolicy } from './api';

const selectClass =
  'h-9 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60';

/** Where guidance goes; `tags` and safety become `appliesTo`. */
type Placement = 'instructions' | 'write' | 'read' | 'tags';

type Draft = {
  name: string;
  kind: PolicyKind;
  scope: PolicyScope;
  projectId: string;
  toolId: string;
  content: string;
  placement: Placement;
  tags: string;
  rule: GuardrailType;
  denyTags: string;
  nameGlob: string;
  limit: string;
  apiKeyIds: string[];
  toolsetIds: string[];
  priority: string;
  enabled: boolean;
};

export type PolicyDefaults = {
  scope?: PolicyScope;
  projectId?: string;
  toolId?: string;
};

const splitTags = (text: string) =>
  text
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);

function draftOf(policy: Policy | null, defaults: PolicyDefaults): Draft {
  const applies = policy?.appliesTo;
  const g = policy?.guardrail;
  return {
    name: policy?.name ?? '',
    kind: policy?.kind ?? 'GUIDANCE',
    scope: policy?.scope ?? defaults.scope ?? 'ACCOUNT',
    projectId: policy?.projectId ?? defaults.projectId ?? '',
    toolId: policy?.toolId ?? defaults.toolId ?? '',
    content: policy?.content ?? '',
    placement: applies?.tags ? 'tags' : (applies?.safety ?? 'instructions'),
    tags: applies?.tags?.join(', ') ?? '',
    rule: g?.type ?? 'require_readonly',
    denyTags: g?.type === 'deny_tools' ? (g.tags?.join(', ') ?? '') : '',
    nameGlob: g?.type === 'deny_tools' ? (g.nameGlob ?? '') : '',
    limit: g?.type === 'max_calls_per_minute' ? String(g.limit) : '60',
    apiKeyIds: g?.apiKeyIds ?? [],
    toolsetIds: g?.toolsetIds ?? [],
    priority: String(policy?.priority ?? 100),
    enabled: policy?.enabled ?? true,
  };
}

function appliesToOf(d: Draft): PolicyAppliesTo | null {
  if (d.scope === 'TOOL' || d.placement === 'instructions') return null;
  if (d.placement === 'tags') return { tags: splitTags(d.tags) };
  return { safety: d.placement };
}

function guardrailOf(d: Draft): Guardrail {
  const targets = {
    ...(d.apiKeyIds.length ? { apiKeyIds: d.apiKeyIds } : {}),
    ...(d.toolsetIds.length && d.scope !== 'ACCOUNT'
      ? { toolsetIds: d.toolsetIds }
      : {}),
  };
  if (d.rule === 'deny_tools') {
    const tags = splitTags(d.denyTags);
    return {
      type: 'deny_tools',
      ...(tags.length ? { tags } : {}),
      ...(d.nameGlob.trim() ? { nameGlob: d.nameGlob.trim() } : {}),
      ...targets,
    };
  }
  if (d.rule === 'max_calls_per_minute') {
    return { type: 'max_calls_per_minute', limit: Number(d.limit), ...targets };
  }
  return { type: 'require_readonly', ...targets };
}

function Checklist({
  legend,
  hint,
  items,
  chosen,
  onChange,
}: {
  legend: string;
  hint?: string;
  items: Array<{ id: string; label: string }>;
  chosen: string[];
  onChange: (ids: string[]) => void;
}) {
  return (
    <fieldset className="space-y-1">
      <legend className="text-sm font-medium">{legend}</legend>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">None yet.</p>
      ) : (
        <div className="max-h-32 space-y-1 overflow-y-auto rounded-md border p-2">
          {items.map((item) => (
            <label key={item.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4"
                checked={chosen.includes(item.id)}
                onChange={(e) =>
                  onChange(
                    e.target.checked
                      ? [...chosen, item.id]
                      : chosen.filter((id) => id !== item.id),
                  )
                }
              />
              {item.label}
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}

/** The project's enabled tools; only mounted once a project is chosen. */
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
      {/* Keeps a preset tool (from its page) selectable before the list loads. */}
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

/** Create or edit a policy. Scope, target and kind are fixed once created. */
export function PolicyDialog({
  policy,
  defaults = {},
  onOpenChange,
}: {
  policy: Policy | null;
  defaults?: PolicyDefaults;
  onOpenChange: (open: boolean) => void;
}) {
  const editing = policy !== null;
  const [draft, setDraft] = useState<Draft>(() => draftOf(policy, defaults));
  const [errors, setErrors] = useState<string[]>([]);
  const ids = {
    name: useId(),
    scope: useId(),
    project: useId(),
    tool: useId(),
    content: useId(),
    placement: useId(),
    tags: useId(),
    rule: useId(),
    denyTags: useId(),
    glob: useId(),
    limit: useId(),
    priority: useId(),
  };
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const projects = useProjects();
  const projectList = projects.data?.pages.flatMap((page) => page.items) ?? [];
  const projectSlug = projectList.find((p) => p.id === draft.projectId)?.slug ?? '';
  const toolsets = useToolsets(
    projectSlug || '-',
    !!projectSlug && draft.kind === 'GUARDRAIL',
  );
  const canSeeKeys =
    usePermission('apikeys:manage') || usePermission('apikeys:manage:own');
  const keys = useApiKeys(canSeeKeys && draft.kind === 'GUARDRAIL');
  const create = useCreatePolicy();
  const update = useUpdatePolicy();

  const guidance = draft.kind === 'GUIDANCE';
  const appliesTo = appliesToOf(draft);
  const bound = guidance && isDescriptionBound({ scope: draft.scope, appliesTo });
  const counter = !guidance
    ? { used: draft.content.length, max: MAX_GUARDRAIL_REASON, note: 'reason' }
    : bound
      ? {
          used: renderPolicyLine(draft.name || ' ', draft.content).length,
          max: MAX_POLICY_TOOL_BLOCK,
          note: 'name included: it goes into tool descriptions',
        }
      : { used: draft.content.length, max: MAX_POLICY_CONTENT, note: 'instructions' };

  const submit = async () => {
    const common = {
      name: draft.name,
      content: draft.content.trim() || null,
      priority: Number(draft.priority),
      enabled: draft.enabled,
    };
    const kindFields = guidance ? { appliesTo } : { guardrail: guardrailOf(draft) };
    try {
      if (policy) {
        await update.mutateAsync({
          id: policy.id,
          body: { version: policy.version, ...common, ...kindFields },
        });
        toast.success('Policy saved');
      } else {
        const body: CreatePolicyInput = {
          scope: draft.scope,
          kind: draft.kind,
          ...(draft.scope !== 'ACCOUNT' ? { projectId: draft.projectId } : {}),
          ...(draft.scope === 'TOOL' ? { toolId: draft.toolId } : {}),
          ...common,
          ...kindFields,
        };
        await create.mutateAsync(body);
        toast.success(`Created ${draft.name}`);
      }
      onOpenChange(false);
    } catch (error) {
      const fields = isApiError(error) ? Object.values(error.fieldErrors).flat() : [];
      const described = describeError(error);
      setErrors(fields.length ? fields : [described.description ?? described.title]);
    }
  };

  const pending = create.isPending || update.isPending;
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit ${policy.name}` : 'New policy'}</DialogTitle>
          <DialogDescription>
            Guidance tells agents how to behave. Enforced rules block calls before they
            reach your API.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor={ids.name}>Name</Label>
            <Input
              id={ids.name}
              value={draft.name}
              placeholder="Ask before refunds"
              onChange={(e) => set('name', e.target.value)}
            />
          </div>

          <fieldset className="space-y-1" disabled={editing}>
            <legend className="text-sm font-medium">Kind</legend>
            <div className="flex gap-4 text-sm">
              {(
                [
                  ['GUIDANCE', 'Guidance (advice)'],
                  ['GUARDRAIL', 'Enforced rule'],
                ] as const
              ).map(([value, label]) => (
                <label key={value} className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="policy-kind"
                    className="size-4"
                    checked={draft.kind === value}
                    onChange={() => set('kind', value)}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={ids.scope}>Applies at</Label>
              <select
                id={ids.scope}
                className={selectClass}
                value={draft.scope}
                disabled={editing}
                onChange={(e) => set('scope', e.target.value as PolicyScope)}
              >
                <option value="ACCOUNT">Whole workspace</option>
                <option value="PROJECT">One project</option>
                <option value="TOOL">One tool</option>
              </select>
            </div>
            {draft.scope !== 'ACCOUNT' && (
              <div className="space-y-1">
                <Label htmlFor={ids.project}>Project</Label>
                <select
                  id={ids.project}
                  className={selectClass}
                  value={draft.projectId}
                  disabled={editing}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, projectId: e.target.value, toolId: '' }))
                  }
                >
                  <option value="">Choose…</option>
                  {draft.projectId &&
                    !projectList.some((p) => p.id === draft.projectId) && (
                      <option value={draft.projectId}>
                        {policy?.projectName ?? 'This project'}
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
          {draft.scope === 'TOOL' && (
            <div className="space-y-1">
              <Label htmlFor={ids.tool}>Tool</Label>
              {editing || !projectSlug ? (
                <select
                  id={ids.tool}
                  className={selectClass}
                  value={draft.toolId}
                  disabled
                >
                  <option value={policy?.toolId ?? ''}>
                    {policy?.toolName ?? 'Choose a project first'}
                  </option>
                </select>
              ) : (
                <ToolPicker
                  id={ids.tool}
                  slug={projectSlug}
                  value={draft.toolId}
                  onChange={(value) => set('toolId', value)}
                />
              )}
            </div>
          )}

          {guidance ? (
            draft.scope !== 'TOOL' && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor={ids.placement}>Shown to agents</Label>
                  <select
                    id={ids.placement}
                    className={selectClass}
                    value={draft.placement}
                    onChange={(e) => set('placement', e.target.value as Placement)}
                  >
                    <option value="instructions">When they connect (all tools)</option>
                    <option value="write">On tools that change data</option>
                    <option value="read">On read-only tools</option>
                    <option value="tags">On tools with these tags</option>
                  </select>
                </div>
                {draft.placement === 'tags' && (
                  <div className="space-y-1">
                    <Label htmlFor={ids.tags}>Tags (comma-separated)</Label>
                    <Input
                      id={ids.tags}
                      value={draft.tags}
                      placeholder="orders, refunds"
                      onChange={(e) => set('tags', e.target.value)}
                    />
                  </div>
                )}
              </div>
            )
          ) : (
            <div className="space-y-3 rounded-md border p-3">
              <div className="space-y-1">
                <Label htmlFor={ids.rule}>Rule</Label>
                <select
                  id={ids.rule}
                  className={selectClass}
                  value={draft.rule}
                  onChange={(e) => set('rule', e.target.value as GuardrailType)}
                >
                  {(Object.keys(guardrailTypeLabels) as GuardrailType[]).map((type) => (
                    <option key={type} value={type}>
                      {guardrailTypeLabels[type]}
                    </option>
                  ))}
                </select>
              </div>
              {draft.rule === 'deny_tools' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor={ids.denyTags}>Tags (comma-separated)</Label>
                    <Input
                      id={ids.denyTags}
                      value={draft.denyTags}
                      onChange={(e) => set('denyTags', e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={ids.glob}>Name pattern</Label>
                    <Input
                      id={ids.glob}
                      className="font-mono"
                      placeholder="delete_*"
                      value={draft.nameGlob}
                      onChange={(e) => set('nameGlob', e.target.value)}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground sm:col-span-2">
                    {draft.scope === 'TOOL'
                      ? 'Leave both empty to block this tool.'
                      : 'Tools must match every filter you fill in.'}
                  </p>
                </div>
              )}
              {draft.rule === 'max_calls_per_minute' && (
                <div className="space-y-1">
                  <Label htmlFor={ids.limit}>Calls per minute, per tool</Label>
                  <Input
                    id={ids.limit}
                    type="number"
                    min={1}
                    value={draft.limit}
                    onChange={(e) => set('limit', e.target.value)}
                  />
                </div>
              )}
              {canSeeKeys && (
                <Checklist
                  legend="Only for these API keys (optional)"
                  hint="Leave empty to apply to every agent."
                  items={(keys.data ?? [])
                    .filter((k) => k.status === 'active')
                    .map((k) => ({ id: k.id, label: k.name }))}
                  chosen={draft.apiKeyIds}
                  onChange={(value) => set('apiKeyIds', value)}
                />
              )}
              {draft.scope !== 'ACCOUNT' && projectSlug && (
                <Checklist
                  legend="Only through these toolsets (optional)"
                  hint="Only applies to calls through these toolsets’ endpoints. Keys that can use the project endpoint aren’t affected there."
                  items={(toolsets.data ?? []).map((t) => ({
                    id: t.id,
                    label: t.name,
                  }))}
                  chosen={draft.toolsetIds}
                  onChange={(value) => set('toolsetIds', value)}
                />
              )}
            </div>
          )}

          <div className="space-y-1">
            <Label htmlFor={ids.content}>
              {guidance
                ? 'Guidance for agents'
                : 'Reason shown to the agent (optional)'}
            </Label>
            <Textarea
              id={ids.content}
              rows={guidance ? 5 : 2}
              value={draft.content}
              placeholder={
                guidance
                  ? 'Never refund more than $50 without asking the user.'
                  : 'Refunds go through the support team.'
              }
              aria-describedby={`${ids.content}-count`}
              onChange={(e) => set('content', e.target.value)}
            />
            <p
              id={`${ids.content}-count`}
              className={
                counter.used > counter.max
                  ? 'text-xs text-destructive'
                  : 'text-xs text-muted-foreground'
              }
            >
              {counter.used} / {counter.max} ({counter.note})
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-4">
            <div className="w-32 space-y-1">
              <Label htmlFor={ids.priority}>Priority</Label>
              <Input
                id={ids.priority}
                type="number"
                min={0}
                max={1000}
                value={draft.priority}
                aria-describedby={`${ids.priority}-hint`}
                onChange={(e) => set('priority', e.target.value)}
              />
            </div>
            <label className="flex h-9 items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4"
                checked={draft.enabled}
                onChange={(e) => set('enabled', e.target.checked)}
              />
              Enabled
            </label>
            <p
              id={`${ids.priority}-hint`}
              className="w-full text-xs text-muted-foreground"
            >
              0–1000. Higher comes first, and is kept when space runs out.
            </p>
          </div>

          {errors.length > 0 && (
            <div role="alert">
              <ul className="list-disc pl-5 text-sm text-destructive">
                {errors.map((error) => (
                  <li key={error}>{error}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={
              pending ||
              !draft.name.trim() ||
              (draft.scope !== 'ACCOUNT' && !draft.projectId) ||
              (draft.scope === 'TOOL' && !draft.toolId)
            }
            onClick={() => void submit()}
          >
            {pending ? 'Saving…' : editing ? 'Save' : 'Create policy'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
