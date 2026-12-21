import { type EvalSuite, type EvalTask, MAX_EVAL_TASKS } from '@specagentify/shared';
import { ArrowLeft, ListChecks, Pencil, Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useProjectSlug } from '@/features/projects/project-layout';
import { useToolCatalog } from '@/features/toolsets/api';
import { usePermission } from '@/features/workspaces/workspace-context';
import { isApiError } from '@/lib/api-client';
import { describeError } from '@/lib/error-actions';
import { useUnsavedChangesGuard } from '@/lib/unsaved-changes';
import { useEvalSuite, useSaveSuite } from './api';
import { expectationLabels } from './labels';
import { TaskDialog } from './task-dialog';

/** `/evals/new` and `/evals/:suiteId/edit`. */
export function EvalSuiteEditorPage() {
  const slug = useProjectSlug();
  const { suiteId } = useParams();
  const suite = useEvalSuite(slug, suiteId);
  if (suiteId && suite.isError) {
    return <ErrorState error={suite.error} onRetry={() => void suite.refetch()} />;
  }
  if (suiteId && !suite.data) {
    return <Skeleton className="h-64 w-full" aria-label="Loading suite" />;
  }
  return <SuiteForm slug={slug} suite={suite.data} />;
}

function SuiteForm({ slug, suite }: { slug: string; suite: EvalSuite | undefined }) {
  const navigate = useNavigate();
  const canEdit = usePermission('tools:write');
  const nameId = useId();
  const [name, setName] = useState(suite?.name ?? '');
  const [tasks, setTasks] = useState<EvalTask[]>(suite?.tasks ?? []);
  /** The task in the dialog; `new` for one that doesn't exist yet. */
  const [editing, setEditing] = useState<EvalTask | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const save = useSaveSuite(slug, suite?.id);
  const catalog = useToolCatalog(slug);
  const names = new Map(catalog.data?.tools.map((tool) => [tool.id, tool.wireName]));
  const toolName = (id: string) =>
    names.get(id) ?? (catalog.data ? 'a tool that’s gone or disabled' : '…');

  const dirty =
    savedId === null &&
    (name !== (suite?.name ?? '') ||
      JSON.stringify(tasks) !== JSON.stringify(suite?.tasks ?? []));
  const guard = useUnsavedChangesGuard(dirty);
  const base = `/projects/${slug}/evals`;

  // Only once the guard knows everything is saved.
  useEffect(() => {
    if (savedId) void navigate(`${base}/${savedId}`);
  }, [savedId, navigate, base]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      const saved = await save.mutateAsync({
        name,
        tasks,
        ...(suite ? { version: suite.version } : {}),
      });
      toast.success('Suite saved');
      setSavedId(saved.id);
    } catch (failure) {
      const fields = isApiError(failure)
        ? Object.values(failure.fieldErrors).flat()
        : [];
      setError(fields[0] ?? describeError(failure).description);
    }
  };

  const keep = (task: EvalTask) => {
    setTasks((current) =>
      current.some(({ id }) => id === task.id)
        ? current.map((other) => (other.id === task.id ? task : other))
        : [...current, task],
    );
    setEditing(null);
  };

  const addButton = (
    <Can permission="tools:write">
      <Button
        type="button"
        variant="outline"
        disabled={tasks.length >= MAX_EVAL_TASKS}
        onClick={() => setEditing('new')}
      >
        <Plus aria-hidden /> Add task
      </Button>
    </Can>
  );

  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" asChild>
        <Link to={suite ? `${base}/${suite.id}` : base}>
          <ArrowLeft aria-hidden /> {suite ? suite.name : 'Evaluations'}
        </Link>
      </Button>
      <form className="space-y-4" noValidate onSubmit={(e) => void submit(e)}>
        <h2 className="text-lg font-semibold">{suite ? 'Edit suite' : 'New suite'}</h2>
        <div className="max-w-md space-y-1">
          <Label htmlFor={nameId}>Name</Label>
          <Input
            id={nameId}
            value={name}
            maxLength={80}
            placeholder="Order questions"
            disabled={!canEdit}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        {tasks.length === 0 ? (
          <EmptyState
            icon={ListChecks}
            title="No tasks yet"
            description="Start with five to ten requests your users really make, and mix in tools that are easy to confuse."
            action={addButton}
          />
        ) : (
          <>
            <ol className="divide-y rounded-lg border">
              {tasks.map((task, index) => (
                <li key={task.id} className="flex items-start gap-3 px-4 py-3 text-sm">
                  <span className="w-5 shrink-0 text-right tabular-nums text-muted-foreground">
                    {index + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="break-words font-medium">{task.prompt}</p>
                    <p className="text-xs text-muted-foreground">
                      {expectationLabels[task.expectation]}
                      {task.acceptedToolIds.length > 0 && (
                        <>
                          :{' '}
                          <code>{task.acceptedToolIds.map(toolName).join(' or ')}</code>
                        </>
                      )}
                    </p>
                  </div>
                  {canEdit && (
                    <div className="flex shrink-0">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Edit task ${index + 1}`}
                        onClick={() => setEditing(task)}
                      >
                        <Pencil aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove task ${index + 1}`}
                        onClick={() =>
                          setTasks(tasks.filter(({ id }) => id !== task.id))
                        }
                      >
                        <Trash2 aria-hidden />
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ol>
            <div className="flex items-center gap-3">
              {addButton}
              <span className="text-xs text-muted-foreground">
                {tasks.length} of {MAX_EVAL_TASKS}
              </span>
            </div>
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Can permission="tools:write">
          <Button type="submit" disabled={save.isPending || !name.trim()}>
            {save.isPending ? 'Saving…' : 'Save suite'}
          </Button>
        </Can>
      </form>
      {editing && (
        <TaskDialog
          slug={slug}
          task={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSave={keep}
        />
      )}
      {guard}
    </div>
  );
}
