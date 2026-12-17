import {
  type ApiKeyCapability,
  apiKeyCapabilities,
  apiKeyCapabilityLabels,
  type ApiKeyView,
  type CreatedApiKey,
  createApiKeySchema,
  DEFAULT_API_KEY_CAPABILITIES,
  type Project,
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
import { useProject, useProjects } from '@/features/projects/api';
import { useToolsets } from '@/features/toolsets/api';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { describeError } from '@/lib/error-actions';
import { useCreateApiKey, useUpdateApiKey } from './api';

const DAY_MS = 86_400_000;
type ExpiryChoice = 'keep' | '30' | '90' | '365' | 'never';

const selectClass =
  'h-8 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function expiryValue(choice: ExpiryChoice): string | null | undefined {
  if (choice === 'keep') return undefined;
  if (choice === 'never') return null;
  // A minute of slack so "365 days" never lands past the server's limit.
  return new Date(Date.now() + Number(choice) * DAY_MS - 60_000).toISOString();
}

/** A chosen project: its environment and, optionally, toolsets (S20). */
type ProjectScope = { environmentId: string; toolsetIds: string[] | null };

/** One project checkbox plus, once chosen, its environment and tools. */
function ProjectChoice({
  project,
  scope,
  onChange,
}: {
  project: Pick<Project, 'id' | 'slug' | 'name'>;
  scope: ProjectScope | undefined;
  onChange: (next: ProjectScope | undefined) => void;
}) {
  const id = useId();
  const checked = scope !== undefined;
  const detail = useProject(project.slug);
  const toolsets = useToolsets(project.slug, checked);
  const limited = scope?.toolsetIds ?? null;
  return (
    <li className="space-y-2 py-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="flex items-center gap-2 text-sm">
          <input
            id={id}
            type="checkbox"
            className="size-4"
            checked={checked}
            onChange={(e) =>
              onChange(
                e.target.checked ? { environmentId: '', toolsetIds: null } : undefined,
              )
            }
          />
          {project.name}
        </label>
        {scope && (
          <div className="flex flex-wrap gap-2">
            <select
              aria-label={`Environment for ${project.name}`}
              className={selectClass}
              value={scope.environmentId}
              onChange={(e) => onChange({ ...scope, environmentId: e.target.value })}
            >
              <option value="">All environments</option>
              {detail.data?.environments.map((env) => (
                <option key={env.id} value={env.id}>
                  {env.name}
                </option>
              ))}
            </select>
            {(limited !== null || (toolsets.data?.length ?? 0) > 0) && (
              <select
                aria-label={`Tools for ${project.name}`}
                className={selectClass}
                value={limited === null ? 'all' : 'toolsets'}
                onChange={(e) =>
                  onChange({
                    ...scope,
                    toolsetIds: e.target.value === 'all' ? null : [],
                  })
                }
              >
                <option value="all">All tools</option>
                <option value="toolsets">Only some toolsets</option>
              </select>
            )}
          </div>
        )}
      </div>
      {scope && limited !== null && (
        <fieldset className="ml-6 space-y-1">
          <legend className="text-xs text-muted-foreground">
            Toolsets of {project.name} this key may use
          </legend>
          {toolsets.data?.map((toolset) => (
            <label key={toolset.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4"
                checked={limited.includes(toolset.id)}
                onChange={(e) =>
                  onChange({
                    ...scope,
                    toolsetIds: e.target.checked
                      ? [...limited, toolset.id]
                      : limited.filter((t) => t !== toolset.id),
                  })
                }
              />
              {toolset.name}
            </label>
          ))}
        </fieldset>
      )}
    </li>
  );
}

/**
 * Create or edit an agent key. Creating hands the new key to `onCreated`,
 * which shows it once.
 */
export function ApiKeyDialog({
  apiKey,
  open,
  onOpenChange,
  onCreated,
  initialProjectIds = [],
  initialToolsetIds = null,
}: {
  apiKey: ApiKeyView | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (created: CreatedApiKey) => void;
  /** Projects ticked when creating (read on mount only). */
  initialProjectIds?: string[];
  /** Toolsets those projects start limited to (null = all tools). */
  initialToolsetIds?: string[] | null;
}) {
  const editing = apiKey !== null;
  const isOwner = useWorkspace().workspace.role === 'OWNER';
  const ids = { name: useId(), expiry: useId() };
  const [name, setName] = useState(apiKey?.name ?? '');
  // Edits resend every project's toolsets: PATCH replaces the scope whole,
  // so dropping them would widen a limited key.
  const [scope, setScope] = useState<Map<string, ProjectScope>>(
    () =>
      new Map(
        apiKey
          ? apiKey.projects.map((p) => [
              p.projectId,
              {
                environmentId: p.environmentId ?? '',
                toolsetIds: p.toolsets ? p.toolsets.map((t) => t.id) : null,
              },
            ])
          : initialProjectIds.map((id) => [
              id,
              { environmentId: '', toolsetIds: initialToolsetIds },
            ]),
      ),
  );
  const [capabilities, setCapabilities] = useState<ApiKeyCapability[]>(
    apiKey?.capabilities ?? DEFAULT_API_KEY_CAPABILITIES,
  );
  const [expiry, setExpiry] = useState<ExpiryChoice>(editing ? 'keep' : '90');
  const [errors, setErrors] = useState<string[]>([]);
  const projects = useProjects();
  const create = useCreateApiKey();
  const update = useUpdateApiKey();
  const projectList = projects.data?.pages.flatMap((page) => page.items) ?? [];

  const setProject = (projectId: string, next: ProjectScope | undefined) =>
    setScope((current) => {
      const copy = new Map(current);
      if (next) copy.set(projectId, next);
      else copy.delete(projectId);
      return copy;
    });

  const toggleCapability = (capability: ApiKeyCapability, on: boolean) =>
    setCapabilities((current) =>
      apiKeyCapabilities.filter((c) => (c === capability ? on : current.includes(c))),
    );

  const submit = async () => {
    const chosen = [...scope].map(([projectId, item]) => ({
      projectId,
      environmentId: item.environmentId || null,
      ...(item.toolsetIds !== null ? { toolsetIds: item.toolsetIds } : {}),
    }));
    if (chosen.some((p) => p.toolsetIds?.length === 0)) {
      setErrors(['Choose at least one toolset, or allow all tools']);
      return;
    }
    const expiresAt = expiryValue(expiry);
    try {
      if (apiKey) {
        await update.mutateAsync({
          id: apiKey.id,
          body: {
            version: apiKey.version,
            name,
            projects: chosen,
            capabilities,
            ...(expiresAt !== undefined ? { expiresAt } : {}),
          },
        });
        toast.success('Key saved');
        onOpenChange(false);
      } else {
        const candidate = { name, projects: chosen, capabilities, expiresAt };
        const parsed = createApiKeySchema.safeParse(candidate);
        if (!parsed.success) {
          setErrors(parsed.error.issues.map((i) => i.message));
          return;
        }
        onCreated(await create.mutateAsync(candidate));
      }
      setErrors([]);
    } catch (error) {
      const described = describeError(error);
      setErrors([described.description ?? described.title]);
    }
  };

  const pending = create.isPending || update.isPending;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {editing ? `Edit ${apiKey.name}` : 'Create an API key'}
          </DialogTitle>
          <DialogDescription>
            An agent uses this key to reach the tools of the projects you pick.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-5">
          <div className="space-y-1">
            <Label htmlFor={ids.name}>Name</Label>
            <Input
              id={ids.name}
              placeholder="Support bot"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <fieldset className="space-y-1">
            <legend className="text-sm font-medium">Projects</legend>
            {projects.isPending ? (
              <p className="text-sm text-muted-foreground">Loading projects…</p>
            ) : projectList.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Create a project first: keys reach the tools of projects.
              </p>
            ) : (
              <ul className="divide-y rounded-md border px-3">
                {projectList.map((project) => (
                  <ProjectChoice
                    key={project.id}
                    project={project}
                    scope={scope.get(project.id)}
                    onChange={(next) => setProject(project.id, next)}
                  />
                ))}
              </ul>
            )}
          </fieldset>
          <fieldset className="space-y-1">
            <legend className="text-sm font-medium">What it can do</legend>
            {apiKeyCapabilities.map((capability) => (
              <label key={capability} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4"
                  checked={capabilities.includes(capability)}
                  onChange={(e) => toggleCapability(capability, e.target.checked)}
                />
                {apiKeyCapabilityLabels[capability]}
              </label>
            ))}
            {capabilities.includes('mcp:tools:call:write') && (
              <p className="text-xs text-amber-700 dark:text-amber-300">
                The agent can create, change and delete data upstream.
              </p>
            )}
          </fieldset>
          <div className="space-y-1">
            <Label htmlFor={ids.expiry}>Expires</Label>
            <select
              id={ids.expiry}
              className={`${selectClass} h-9 w-full`}
              value={expiry}
              onChange={(e) => setExpiry(e.target.value as ExpiryChoice)}
            >
              {editing && (
                <option value="keep">
                  Keep{' '}
                  {apiKey.expiresAt
                    ? `(${new Date(apiKey.expiresAt).toLocaleDateString()})`
                    : '(never)'}
                </option>
              )}
              <option value="30">In 30 days</option>
              <option value="90">In 90 days</option>
              <option value="365">In a year</option>
              {isOwner && <option value="never">Never (owners only)</option>}
            </select>
            {expiry === 'never' && (
              <p className="text-xs text-amber-700 dark:text-amber-300">
                A key that never expires keeps working until someone revokes it.
              </p>
            )}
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
              pending || !name.trim() || scope.size === 0 || capabilities.length === 0
            }
            onClick={() => void submit()}
          >
            {pending ? 'Saving…' : editing ? 'Save' : 'Create key'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
