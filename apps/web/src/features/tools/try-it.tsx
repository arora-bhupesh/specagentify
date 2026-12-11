import { executionErrorCatalogue, type ExecutionResult } from '@specagentify/shared';
import { Play } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Can } from '@/components/can';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { CopyButton } from '@/components/copy-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { ReplayState } from '@/features/activity/activity-detail-dialog';
import { useProject } from '@/features/projects/api';
import { describeError } from '@/lib/error-actions';
import { formatDuration } from '@/lib/format';
import { useExecuteTool } from './api';
import { useToolContext } from './tool-detail-layout';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const selectClass =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

type FieldSpec = {
  name: string;
  type: 'string' | 'number' | 'integer' | 'boolean';
  required: boolean;
  enum?: Array<string | number>;
  description?: string;
};

/** Top-level scalar properties become form fields; everything else is JSON. */
export function scalarFields(schema: unknown): FieldSpec[] {
  if (typeof schema !== 'object' || schema === null) return [];
  const { properties, required } = schema as {
    properties?: Record<
      string,
      { type?: unknown; enum?: unknown; description?: unknown }
    >;
    required?: unknown;
  };
  if (!properties) return [];
  const requiredSet = new Set(Array.isArray(required) ? (required as string[]) : []);
  return Object.entries(properties).flatMap(([name, prop]) => {
    const type = prop?.type;
    if (
      type !== 'string' &&
      type !== 'number' &&
      type !== 'integer' &&
      type !== 'boolean'
    ) {
      return [];
    }
    return [
      {
        name,
        type,
        required: requiredSet.has(name),
        ...(Array.isArray(prop.enum)
          ? { enum: prop.enum as Array<string | number> }
          : {}),
        ...(typeof prop.description === 'string'
          ? { description: prop.description }
          : {}),
      },
    ];
  });
}

/** An example's arguments, whatever shape it was stored in. */
function exampleArgs(example: unknown): Record<string, unknown> | null {
  if (typeof example !== 'object' || example === null) return null;
  const record = example as Record<string, unknown>;
  const candidate = record.input ?? record.args ?? record.arguments ?? record;
  return typeof candidate === 'object' &&
    candidate !== null &&
    !Array.isArray(candidate)
    ? (candidate as Record<string, unknown>)
    : null;
}

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/** A curl command for the (already redacted) request. */
export function curlOf(request: NonNullable<ExecutionResult['request']>): string {
  const parts = [`curl -X ${request.method} ${quote(request.url)}`];
  for (const [name, value] of Object.entries(request.headers)) {
    if (name === 'accept-encoding') continue;
    parts.push(`-H ${quote(`${name}: ${value}`)}`);
  }
  if (request.body !== undefined) parts.push(`--data ${quote(request.body)}`);
  return parts.join(' \\\n  ');
}

function parseArgs(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text || '{}');
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** "Try it": run the tool with the project's credentials and see exactly what happened. */
export function ToolTryIt({ initialArgs }: { initialArgs?: Record<string, unknown> }) {
  const { slug, tool } = useToolContext();
  const project = useProject(slug);
  const execute = useExecuteTool(slug, tool.id);
  const ids = { args: useId(), env: useId() };
  // A replay from the activity log arrives in router state (never the URL:
  // arguments can hold personal data).
  const replay = (useLocation().state as Partial<ReplayState> | null)?.replay;
  const [argsText, setArgsText] = useState(() =>
    JSON.stringify(replay?.args ?? initialArgs ?? {}, null, 2),
  );
  const [environmentId, setEnvironmentId] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<ExecutionResult | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);

  const fields = useMemo(() => scalarFields(tool.effective.mcpInputSchema), [tool]);
  const examples = tool.effective.examples
    .map(exampleArgs)
    .filter((args): args is Record<string, unknown> => args !== null);
  const args = parseArgs(argsText);
  const changesData =
    !READ_METHODS.has(tool.method.toUpperCase()) ||
    tool.effective.safety.requiresConfirmation === true;

  const setField = (field: FieldSpec, raw: string | boolean) => {
    const next = { ...(args ?? {}) };
    let value: unknown = raw;
    if (field.type === 'number' || field.type === 'integer') {
      value = raw === '' ? undefined : Number(raw);
    } else if (raw === '') {
      value = undefined;
    }
    const entries = Object.entries(next).filter(([key]) => key !== field.name);
    if (value !== undefined) entries.push([field.name, value]);
    setArgsText(JSON.stringify(Object.fromEntries(entries), null, 2));
  };

  const run = async (confirmed: boolean) => {
    if (!args) return;
    setRequestError(null);
    try {
      setResult(
        await execute.mutateAsync({
          args,
          ...(environmentId ? { environmentId } : {}),
          ...(confirmed ? { confirmed: true } : {}),
        }),
      );
    } catch (error) {
      const described = describeError(error);
      setRequestError(described.description ?? described.title);
    }
  };

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section aria-labelledby={`${ids.args}-title`} className="min-w-0 space-y-4">
        <h2 id={`${ids.args}-title`} className="text-sm font-semibold">
          Arguments
        </h2>
        {replay && (
          <p role="status" className="rounded-md border bg-muted/50 p-3 text-sm">
            Replaying a logged call.
            {replay.masked.length > 0 &&
              ` Re-enter the values that were redacted: ${replay.masked.join(', ')}.`}
          </p>
        )}
        {examples.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">Examples:</span>
            {examples.slice(0, 5).map((example, index) => (
              <Button
                key={index}
                size="sm"
                variant="outline"
                onClick={() => setArgsText(JSON.stringify(example, null, 2))}
              >
                Example {index + 1}
              </Button>
            ))}
          </div>
        )}
        {fields.length > 0 && (
          <fieldset className="grid gap-3 sm:grid-cols-2" disabled={!args}>
            <legend className="sr-only">Simple arguments</legend>
            {fields.map((field) => (
              <ScalarField
                key={field.name}
                field={field}
                value={args?.[field.name]}
                onChange={(raw) => setField(field, raw)}
              />
            ))}
          </fieldset>
        )}
        <div className="space-y-1">
          <Label htmlFor={ids.args}>Arguments (JSON)</Label>
          <Textarea
            id={ids.args}
            className="min-h-40 font-mono text-xs"
            spellCheck={false}
            value={argsText}
            aria-invalid={!args}
            onChange={(e) => setArgsText(e.target.value)}
          />
          {!args && (
            <p className="text-xs text-destructive">
              Enter a JSON object, like {'{ "id": 1 }'}.
            </p>
          )}
        </div>
        <div className="space-y-1">
          <Label htmlFor={ids.env}>Environment</Label>
          <select
            id={ids.env}
            className={selectClass}
            value={environmentId}
            onChange={(e) => setEnvironmentId(e.target.value)}
          >
            <option value="">Default environment</option>
            {project.data?.environments.map((env) => (
              <option key={env.id} value={env.id}>
                {env.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-center gap-3">
          <Can permission="tools:write">
            <Button
              disabled={!args || execute.isPending}
              onClick={() => (changesData ? setConfirming(true) : void run(false))}
            >
              <Play aria-hidden /> {execute.isPending ? 'Running…' : 'Run'}
            </Button>
          </Can>
          {changesData && (
            <p className="text-xs text-muted-foreground">
              This tool can change data; you’ll be asked to confirm.
            </p>
          )}
        </div>
      </section>
      <section aria-label="Result" aria-live="polite" className="min-w-0 space-y-3">
        {requestError && (
          <p role="alert" className="text-sm text-destructive">
            {requestError}
          </p>
        )}
        {result ? (
          <ResultView result={result} />
        ) : (
          <p className="text-sm text-muted-foreground">
            Run the tool to see the response. Calls go to the real API with the
            project’s credentials.
          </p>
        )}
      </section>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Run ${tool.wireName}?`}
        description="This sends a real request that can create, change or delete data in the API."
        confirmLabel="Run it"
        destructive
        pending={execute.isPending}
        onConfirm={async () => {
          await run(true);
          setConfirming(false);
        }}
      />
    </div>
  );
}

function ScalarField({
  field,
  value,
  onChange,
}: {
  field: FieldSpec;
  value: unknown;
  onChange: (raw: string | boolean) => void;
}) {
  const id = useId();
  const label = `${field.name}${field.required ? ' *' : ''}`;
  if (field.type === 'boolean') {
    return (
      <label htmlFor={id} className="flex items-center gap-2 text-sm">
        <input
          id={id}
          type="checkbox"
          className="size-4"
          checked={value === true}
          onChange={(e) => onChange(e.target.checked)}
        />
        {label}
      </label>
    );
  }
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      {field.enum ? (
        <select
          id={id}
          className={selectClass}
          value={value === undefined ? '' : String(value)}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">—</option>
          {field.enum.map((option) => (
            <option key={String(option)} value={String(option)}>
              {String(option)}
            </option>
          ))}
        </select>
      ) : (
        <Input
          id={id}
          type={field.type === 'string' ? 'text' : 'number'}
          value={value === undefined || value === null ? '' : String(value)}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {field.description && (
        <p className="text-xs text-muted-foreground">{field.description}</p>
      )}
    </div>
  );
}

function ResultView({ result }: { result: ExecutionResult }) {
  const issues = result.error?.details?.issues;
  const preview = result.error?.details?.bodyPreview;
  const output =
    result.output === undefined
      ? undefined
      : typeof result.output === 'string'
        ? result.output
        : JSON.stringify(result.output, null, 2);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge variant={result.ok ? 'success' : 'destructive'}>
          {result.ok ? 'Succeeded' : 'Failed'}
        </Badge>
        {result.http && <span>HTTP {result.http.status}</span>}
        <span className="text-muted-foreground">
          {formatDuration(result.durationMs)}
        </span>
        {result.environment && (
          <span className="text-muted-foreground">· {result.environment.name}</span>
        )}
        {result.appliedHooks?.length ? (
          <span className="text-muted-foreground">
            · Hooks: {result.appliedHooks.join(', ')}
          </span>
        ) : null}
      </div>
      {result.error && (
        <div
          role="alert"
          className="space-y-1 rounded-md border border-destructive/40 p-3 text-sm"
        >
          <p className="font-medium">
            {result.error.message}{' '}
            <code className="text-xs">({result.error.code})</code>
          </p>
          <p className="text-muted-foreground">
            {executionErrorCatalogue[result.error.code].hint}
          </p>
          {Array.isArray(issues) && (
            <ul className="list-disc pl-5">
              {(issues as Array<{ path: string; message: string }>).map((issue) => (
                <li key={`${issue.path}:${issue.message}`}>
                  <code>{issue.path}</code> {issue.message}
                </li>
              ))}
            </ul>
          )}
          {typeof preview === 'string' && (
            <pre className="max-h-40 overflow-auto rounded bg-muted p-2 text-xs">
              {preview}
            </pre>
          )}
        </div>
      )}
      {output !== undefined && (
        <div className="space-y-1">
          <h3 className="text-sm font-semibold">Response</h3>
          <pre className="max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs">
            {output === 'null' ? '(empty)' : output}
          </pre>
        </div>
      )}
      {result.request && (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Request</h3>
            <CopyButton value={curlOf(result.request)} label="Copy as curl" size="sm" />
          </div>
          <pre className="max-h-48 overflow-auto rounded-md bg-muted p-3 text-xs">
            {`${result.request.method} ${result.request.url}\n${Object.entries(
              result.request.headers,
            )
              .map(([name, value]) => `${name}: ${value}`)
              .join('\n')}`}
          </pre>
          <p className="text-xs text-muted-foreground">Credentials are shown as •••.</p>
        </div>
      )}
    </div>
  );
}
