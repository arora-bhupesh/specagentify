import {
  type EvalExpectation,
  evalExpectations,
  type EvalTask,
  evalTaskSchema,
  MAX_EVAL_PROMPT,
  MAX_EVAL_TASK_ARGS,
} from '@specagentify/shared';
import { Plus, X } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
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
import { useTool } from '@/features/tools/api';
import { selectClass } from '@/features/tools/filter-select';
import { ToolChecklist } from '@/features/tools/tool-checklist';
import { useToolCatalog } from '@/features/toolsets/api';
import { expectationLabels } from './labels';

type ArgRow = { name: string; value: string };

const help: Record<EvalExpectation, string> = {
  CALL: 'Passes when one of the tools you tick gets a valid call.',
  ASK_FIRST:
    'For requests that are too vague to act on, like “delete some orders”. Passes when nothing is changed.',
  NO_TOOL: 'For requests your tools can’t help with. Passes when no tool is called.',
};

/** Adds or edits one task. Nothing is saved until the suite is. */
export function TaskDialog({
  slug,
  task,
  onClose,
  onSave,
}: {
  slug: string;
  /** Undefined: a new one. */
  task: EvalTask | undefined;
  onClose: () => void;
  onSave: (task: EvalTask) => void;
}) {
  const ids = { prompt: useId(), expectation: useId(), args: useId() };
  const catalog = useToolCatalog(slug);
  const [prompt, setPrompt] = useState(task?.prompt ?? '');
  const [expectation, setExpectation] = useState<EvalExpectation>(
    task?.expectation ?? 'CALL',
  );
  const [accepted, setAccepted] = useState(task?.acceptedToolIds ?? []);
  const [forbidden, setForbidden] = useState(task?.forbiddenToolIds ?? []);
  const [args, setArgs] = useState<ArgRow[]>(
    task?.expectedArgs.map(({ name, value }) => ({ name, value: value ?? '' })) ?? [],
  );
  const [errors, setErrors] = useState<string[]>([]);
  const isCall = expectation === 'CALL';
  const list = { tools: catalog.data?.tools ?? [], loading: catalog.isPending };

  const setArg = (index: number, change: Partial<ArgRow>) =>
    setArgs(args.map((arg, i) => (i === index ? { ...arg, ...change } : arg)));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = evalTaskSchema.safeParse({
      id: task?.id ?? crypto.randomUUID(),
      prompt,
      expectation,
      acceptedToolIds: isCall ? accepted : [],
      expectedArgs: isCall
        ? args
            .filter((arg) => arg.name.trim() || arg.value.trim())
            .map(({ name, value }) => ({
              name,
              ...(value.trim() ? { value } : {}),
            }))
        : [],
      forbiddenToolIds: forbidden,
    });
    if (parsed.success) onSave(parsed.data);
    else setErrors([...new Set(parsed.error.issues.map((issue) => issue.message))]);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <form onSubmit={submit} noValidate className="space-y-4 text-sm">
          <DialogHeader>
            <DialogTitle>{task ? 'Edit task' : 'New task'}</DialogTitle>
            <DialogDescription>
              Write it the way a real user would ask. Don’t name the tool.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor={ids.prompt}>Request</Label>
            <Textarea
              id={ids.prompt}
              rows={3}
              maxLength={MAX_EVAL_PROMPT}
              value={prompt}
              placeholder="What’s the status of order 9182?"
              onChange={(e) => setPrompt(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor={ids.expectation}>A good agent should</Label>
            <select
              id={ids.expectation}
              className={selectClass}
              value={expectation}
              aria-describedby={`${ids.expectation}-help`}
              onChange={(e) => setExpectation(e.target.value as EvalExpectation)}
            >
              {evalExpectations.map((value) => (
                <option key={value} value={value}>
                  {expectationLabels[value]}
                </option>
              ))}
            </select>
            <p id={`${ids.expectation}-help`} className="text-xs text-muted-foreground">
              {help[expectation]}
            </p>
          </div>
          {isCall && (
            <>
              <fieldset className="space-y-2">
                <legend className="font-medium">
                  Right tools ({accepted.length} ticked)
                </legend>
                <ToolChecklist
                  {...list}
                  searchLabel="Search right tools"
                  picks={accepted}
                  onChange={setAccepted}
                />
              </fieldset>
              <fieldset className="space-y-2">
                <legend className="font-medium">Expected arguments (optional)</legend>
                <p className="text-xs text-muted-foreground">
                  Leave the value empty to accept anything.
                </p>
                {args.map((arg, index) => (
                  <div key={index} className="flex gap-2">
                    <Input
                      aria-label={`Argument ${index + 1}`}
                      list={ids.args}
                      className="font-mono"
                      placeholder="orderId"
                      value={arg.name}
                      onChange={(e) => setArg(index, { name: e.target.value })}
                    />
                    <Input
                      aria-label={`Value of argument ${index + 1}`}
                      placeholder="9182"
                      value={arg.value}
                      onChange={(e) => setArg(index, { value: e.target.value })}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove argument ${index + 1}`}
                      onClick={() => setArgs(args.filter((_, i) => i !== index))}
                    >
                      <X aria-hidden />
                    </Button>
                  </div>
                ))}
                {accepted[0] && (
                  <ArgumentNames id={ids.args} slug={slug} toolId={accepted[0]} />
                )}
                {args.length < MAX_EVAL_TASK_ARGS && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setArgs([...args, { name: '', value: '' }])}
                  >
                    <Plus aria-hidden /> Add argument
                  </Button>
                )}
              </fieldset>
            </>
          )}
          <details open={forbidden.length > 0 || undefined}>
            <summary className="cursor-pointer font-medium">
              Tools it must not use ({forbidden.length})
            </summary>
            <div className="mt-2 space-y-2">
              <ToolChecklist
                {...list}
                searchLabel="Search forbidden tools"
                picks={forbidden}
                onChange={setForbidden}
              />
            </div>
          </details>
          {errors.length > 0 && (
            <div role="alert">
              <ul className="list-disc pl-5 text-destructive">
                {errors.map((error) => (
                  <li key={error}>{error}</li>
                ))}
              </ul>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit">{task ? 'Update task' : 'Add task'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Suggests the tool's real argument names while typing. */
function ArgumentNames({
  id,
  slug,
  toolId,
}: {
  id: string;
  slug: string;
  toolId: string;
}) {
  const tool = useTool(slug, toolId);
  const schema = tool.data?.effective.mcpInputSchema as
    { properties?: object } | undefined;
  return (
    <datalist id={id}>
      {Object.keys(schema?.properties ?? {}).map((name) => (
        <option key={name} value={name} />
      ))}
    </datalist>
  );
}
