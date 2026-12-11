import {
  type HookPhase,
  hookStepLabels,
  type HookStepType,
  hookStepTypesByPhase,
} from '@specagentify/shared';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export const selectClass =
  'h-9 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60';

/** A step as edited: the API validates the shape. */
export type DraftStep = Record<string, unknown> & { type: HookStepType };

type FieldKind = 'text' | 'number' | 'json' | 'list' | 'numbers';
type FieldSpec = {
  key: string;
  label: string;
  kind: FieldKind;
  placeholder?: string;
  optional?: boolean;
};

const PATH_HINT = 'data.items, [*].id';

const fields: Record<Exclude<HookStepType, 'map_error'>, FieldSpec[]> = {
  set_header: [
    { key: 'name', label: 'Header', kind: 'text', placeholder: 'X-Tenant' },
    { key: 'value', label: 'Value', kind: 'text' },
  ],
  set_query: [
    { key: 'name', label: 'Parameter', kind: 'text', placeholder: 'region' },
    { key: 'value', label: 'Value', kind: 'text' },
  ],
  set_arg_default: [
    { key: 'arg', label: 'Argument', kind: 'text' },
    { key: 'value', label: 'Default (JSON)', kind: 'json', placeholder: '20' },
  ],
  remove_arg: [{ key: 'arg', label: 'Argument', kind: 'text' }],
  rename_arg: [
    { key: 'from', label: 'From', kind: 'text' },
    { key: 'to', label: 'To', kind: 'text' },
  ],
  pick: [{ key: 'path', label: 'Path to keep', kind: 'text', placeholder: 'data' }],
  omit: [
    {
      key: 'paths',
      label: 'Paths to remove (comma-separated)',
      kind: 'list',
      placeholder: '[*].customer.email',
    },
  ],
  rename: [
    { key: 'path', label: 'Field', kind: 'text', placeholder: PATH_HINT },
    { key: 'to', label: 'New name', kind: 'text' },
  ],
  limit_array: [
    {
      key: 'path',
      label: 'List (empty: the whole result)',
      kind: 'text',
      optional: true,
    },
    { key: 'max', label: 'At most', kind: 'number' },
  ],
  map_array: [
    {
      key: 'path',
      label: 'List (empty: the whole result)',
      kind: 'text',
      optional: true,
    },
    {
      key: 'fields',
      label: 'Fields to keep (comma-separated)',
      kind: 'list',
      placeholder: 'id, name',
    },
  ],
  retry: [
    { key: 'maxRetries', label: 'Retries (1 or 2)', kind: 'number' },
    {
      key: 'statuses',
      label: 'Also retry these statuses (optional)',
      kind: 'numbers',
      placeholder: '500',
      optional: true,
    },
  ],
};

export function newStep(type: HookStepType): DraftStep {
  switch (type) {
    case 'map_error':
      return { type, match: { kind: 'status', min: 400, max: 499 }, message: '' };
    case 'retry':
      return { type, maxRetries: 1 };
    case 'limit_array':
      return { type, max: 20 };
    case 'omit':
      return { type, paths: [] };
    case 'map_array':
      return { type, fields: [] };
    default:
      return { type } as DraftStep;
  }
}

const split = (text: string) =>
  text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

function textOf(spec: FieldSpec, value: unknown): string {
  if (value === undefined) return '';
  if (spec.kind === 'list' || spec.kind === 'numbers')
    return Array.isArray(value) ? value.join(', ') : '';
  if (spec.kind === 'json')
    return typeof value === 'string' ? value : JSON.stringify(value);
  return String(value);
}

function valueOf(spec: FieldSpec, text: string): unknown {
  if (spec.optional && text.trim() === '') return undefined;
  switch (spec.kind) {
    case 'number':
      return text.trim() === '' ? undefined : Number(text);
    case 'list':
      return split(text);
    case 'numbers':
      return split(text).map(Number);
    case 'json':
      try {
        return JSON.parse(text);
      } catch {
        return text; // a bare word is a string
      }
    default:
      return text;
  }
}

function withField(step: DraftStep, key: string, value: unknown): DraftStep {
  const rest = Object.fromEntries(Object.entries(step).filter(([k]) => k !== key));
  return (value === undefined ? rest : { ...rest, [key]: value }) as DraftStep;
}

function MatchFields({
  step,
  onChange,
}: {
  step: DraftStep;
  onChange: (step: DraftStep) => void;
}) {
  const id = useId();
  const match = (step.match ?? { kind: 'status', min: 400, max: 499 }) as {
    kind: 'status' | 'timeout' | 'unreachable';
    min?: number;
    max?: number;
  };
  const setMatch = (next: object) => onChange({ ...step, match: next });
  return (
    <div className="grid gap-2 sm:grid-cols-3">
      <div className="space-y-1">
        <Label htmlFor={`${id}-kind`}>When</Label>
        <select
          id={`${id}-kind`}
          className={selectClass}
          value={match.kind}
          onChange={(e) => {
            const kind = e.target.value;
            setMatch(kind === 'status' ? { kind, min: 400, max: 499 } : { kind });
          }}
        >
          <option value="status">The API returns a status</option>
          <option value="timeout">The API times out</option>
          <option value="unreachable">The API can’t be reached</option>
        </select>
      </div>
      {match.kind === 'status' &&
        (['min', 'max'] as const).map((bound) => (
          <div key={bound} className="space-y-1">
            <Label htmlFor={`${id}-${bound}`}>{bound === 'min' ? 'From' : 'To'}</Label>
            <Input
              id={`${id}-${bound}`}
              type="number"
              min={400}
              max={599}
              value={match[bound] ?? ''}
              onChange={(e) => setMatch({ ...match, [bound]: Number(e.target.value) })}
            />
          </div>
        ))}
      <div className="space-y-1 sm:col-span-3">
        <Label htmlFor={`${id}-message`}>Message for the agent</Label>
        <Input
          id={`${id}-message`}
          value={String(step.message ?? '')}
          placeholder="Couldn’t save ({status}): {body.error.message}"
          onChange={(e) => onChange({ ...step, message: e.target.value })}
        />
        <p className="text-xs text-muted-foreground">
          Use {'{status}'}, {'{code}'} and {'{body.path}'}. Body values are redacted,
          never stored, and limited to 200 characters.
        </p>
      </div>
    </div>
  );
}

function StepFields({
  step,
  onChange,
}: {
  step: DraftStep;
  onChange: (step: DraftStep) => void;
}) {
  const id = useId();
  if (step.type === 'map_error') return <MatchFields step={step} onChange={onChange} />;
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {fields[step.type].map((spec) => (
        <div key={spec.key} className="space-y-1">
          <Label htmlFor={`${id}-${spec.key}`}>{spec.label}</Label>
          <Input
            id={`${id}-${spec.key}`}
            className={
              spec.kind === 'text' && spec.key.includes('path')
                ? 'font-mono'
                : undefined
            }
            type={spec.kind === 'number' ? 'number' : 'text'}
            placeholder={spec.placeholder}
            defaultValue={textOf(spec, step[spec.key])}
            onChange={(e) =>
              onChange(withField(step, spec.key, valueOf(spec, e.target.value)))
            }
          />
        </div>
      ))}
    </div>
  );
}

/** Ordered steps of one phase: add, edit, move, remove. */
export function StepEditor({
  phase,
  steps,
  onChange,
}: {
  phase: HookPhase;
  steps: DraftStep[];
  onChange: (steps: DraftStep[]) => void;
}) {
  const addId = useId();
  const types = hookStepTypesByPhase[phase];
  const replace = (index: number, step: DraftStep) =>
    onChange(steps.map((s, i) => (i === index ? step : s)));
  const move = (index: number, by: -1 | 1) => {
    const next = [...steps];
    [next[index], next[index + by]] = [next[index + by]!, next[index]!];
    onChange(next);
  };
  return (
    <div className="space-y-2">
      <ol className="space-y-2" aria-label="Steps">
        {steps.map((step, index) => (
          // Keyed by position and type: fields keep their text while typing.
          <li key={`${index}-${step.type}`} className="space-y-2 rounded-md border p-3">
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground tabular-nums">
                {index + 1}.
              </span>
              <span className="flex-1 text-sm font-medium">
                {hookStepLabels[step.type]}
              </span>
              <Button
                size="icon"
                variant="ghost"
                aria-label={`Move step ${index + 1} up`}
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                <ArrowUp aria-hidden="true" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                aria-label={`Move step ${index + 1} down`}
                disabled={index === steps.length - 1}
                onClick={() => move(index, 1)}
              >
                <ArrowDown aria-hidden="true" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                aria-label={`Remove step ${index + 1}`}
                onClick={() => onChange(steps.filter((_, i) => i !== index))}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </div>
            <StepFields step={step} onChange={(next) => replace(index, next)} />
          </li>
        ))}
      </ol>
      <div className="flex items-end gap-2">
        <div className="flex-1 space-y-1">
          <Label htmlFor={addId}>Add a step</Label>
          <select
            id={addId}
            className={selectClass}
            value=""
            onChange={(e) => {
              if (e.target.value)
                onChange([...steps, newStep(e.target.value as HookStepType)]);
            }}
          >
            <option value="">Choose…</option>
            {types.map((type) => (
              <option key={type} value={type}>
                {hookStepLabels[type]}
              </option>
            ))}
          </select>
        </div>
        <Plus aria-hidden="true" className="mb-2 size-4 text-muted-foreground" />
      </div>
    </div>
  );
}
