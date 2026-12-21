import {
  httpMethods,
  type ManualParam,
  type ManualToolDefinition,
  type ManualToolDefinitionInput,
  manualToolDefinitionSchema,
} from '@specagentify/shared';
import { Plus, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { Can } from '@/components/can';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

const selectClass =
  'h-9 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

const emptyParam = (): ManualParam => ({
  name: '',
  in: 'query',
  type: 'string',
  required: false,
});

/** Builder for a tool that isn't in any spec. */
export function ManualToolForm({
  initial,
  pending,
  submitLabel,
  onSubmit,
}: {
  initial?: ManualToolDefinition;
  pending: boolean;
  submitLabel: string;
  onSubmit: (definition: ManualToolDefinitionInput) => void;
}) {
  const ids = {
    method: useId(),
    path: useId(),
    summary: useId(),
    description: useId(),
    body: useId(),
  };
  const [method, setMethod] = useState<ManualToolDefinitionInput['method']>(
    initial?.method ?? 'GET',
  );
  const [path, setPath] = useState(initial?.path ?? '/');
  const [summary, setSummary] = useState(initial?.summary ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [params, setParams] = useState<ManualParam[]>(initial?.parameters ?? []);
  const [body, setBody] = useState(
    initial?.requestBody ? JSON.stringify(initial.requestBody.schema, null, 2) : '',
  );
  const [errors, setErrors] = useState<string[]>([]);
  const allowsBody = method !== 'GET' && method !== 'DELETE';

  const setParam = (index: number, patch: Partial<ManualParam>) =>
    setParams((current) =>
      current.map((p, i) => (i === index ? { ...p, ...patch } : p)),
    );

  const submit = () => {
    let schema: Record<string, unknown> | undefined;
    if (allowsBody && body.trim()) {
      try {
        schema = JSON.parse(body) as Record<string, unknown>;
      } catch {
        setErrors(['The body schema is not valid JSON.']);
        return;
      }
    }
    const candidate: ManualToolDefinitionInput = {
      ...(initial?.name ? { name: initial.name } : {}),
      method,
      path: path.trim(),
      summary: summary.trim(),
      ...(description.trim() ? { description: description.trim() } : {}),
      parameters: params,
      ...(schema ? { requestBody: { required: true, schema } } : {}),
    };
    const parsed = manualToolDefinitionSchema.safeParse(candidate);
    if (!parsed.success) {
      setErrors(
        parsed.error.issues.map(
          (issue) => `${issue.path.join('.') || 'definition'}: ${issue.message}`,
        ),
      );
      return;
    }
    setErrors([]);
    onSubmit(candidate);
  };

  return (
    <div className="max-w-3xl space-y-6">
      <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
        <div className="space-y-1">
          <Label htmlFor={ids.method}>Method</Label>
          <select
            id={ids.method}
            className={`${selectClass} w-full`}
            value={method}
            onChange={(e) => setMethod(e.target.value as typeof method)}
          >
            {httpMethods.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor={ids.path}>
            Path (relative to the environment’s base URL)
          </Label>
          <Input
            id={ids.path}
            className="font-mono"
            placeholder="/orders/{orderId}"
            value={path}
            onChange={(e) => setPath(e.target.value)}
          />
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor={ids.summary}>Summary</Label>
        <Input
          id={ids.summary}
          maxLength={200}
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor={ids.description}>Description (optional)</Label>
        <Textarea
          id={ids.description}
          rows={3}
          maxLength={1024}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>

      <fieldset className="space-y-2">
        <legend className="font-medium">Parameters</legend>
        <p className="text-sm text-muted-foreground">
          Each {'{placeholder}'} in the path needs a path parameter with the same name.
        </p>
        {params.map((param, index) => (
          <div
            key={index}
            className="grid items-end gap-2 sm:grid-cols-[1fr_7rem_7rem_auto_auto]"
          >
            <Input
              aria-label={`Parameter ${index + 1} name`}
              placeholder="name"
              className="font-mono"
              value={param.name}
              onChange={(e) => setParam(index, { name: e.target.value })}
            />
            <select
              aria-label={`Parameter ${index + 1} location`}
              className={selectClass}
              value={param.in}
              onChange={(e) =>
                setParam(index, { in: e.target.value as ManualParam['in'] })
              }
            >
              <option value="path">path</option>
              <option value="query">query</option>
              <option value="header">header</option>
            </select>
            <select
              aria-label={`Parameter ${index + 1} type`}
              className={selectClass}
              value={param.type}
              onChange={(e) =>
                setParam(index, { type: e.target.value as ManualParam['type'] })
              }
            >
              <option>string</option>
              <option>integer</option>
              <option>number</option>
              <option>boolean</option>
            </select>
            <label className="flex h-9 items-center gap-1 text-sm">
              <input
                type="checkbox"
                className="h-4 w-4 accent-primary"
                checked={param.in === 'path' || Boolean(param.required)}
                disabled={param.in === 'path'}
                onChange={(e) => setParam(index, { required: e.target.checked })}
              />
              required
            </label>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={`Remove parameter ${index + 1}`}
              onClick={() => setParams((c) => c.filter((_, i) => i !== index))}
            >
              <Trash2 aria-hidden />
            </Button>
          </div>
        ))}
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => setParams((c) => [...c, emptyParam()])}
        >
          <Plus aria-hidden /> Add parameter
        </Button>
      </fieldset>

      {allowsBody && (
        <div className="space-y-1">
          <Label htmlFor={ids.body}>JSON body schema (optional)</Label>
          <Textarea
            id={ids.body}
            rows={8}
            spellCheck={false}
            className="font-mono text-xs"
            placeholder={
              '{\n  "properties": { "text": { "type": "string" } },\n  "required": ["text"]\n}'
            }
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
        </div>
      )}

      {errors.length > 0 && (
        <div role="alert">
          <ul className="list-disc space-y-1 pl-5 text-sm text-destructive">
            {errors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </div>
      )}
      <Can permission="tools:write">
        <Button disabled={pending} onClick={submit}>
          {pending ? 'Saving…' : submitLabel}
        </Button>
      </Can>
    </div>
  );
}
